import semver from 'semver';

import type { DeepSeekHostContract } from '../../../../shared/chat/deepSeekBinary.ts';
import {
  assertDeepSeekReleaseHostContract,
  assertDeepSeekReleaseMinServerVersion,
  decodeDeepSeekReleaseManifest,
  DEEPSEEK_RELEASE_DOWNLOAD_ORIGIN,
  DEEPSEEK_RELEASE_MANIFEST_FILE,
  selectDeepSeekReleaseAsset,
  type DeepSeekReleaseAsset,
  type DeepSeekReleaseManifest,
} from '../../../../shared/node/deepSeekRelease.ts';
import distribution from '../../../deepseek-distribution.json' with { type: 'json' };
import { isolatedFetchWithLimits } from '../isolatedFetch.ts';
import { compareProductVersions } from '../../../../shared/runtime/productReleaseVersion.ts';

export const LATEST_RELEASE = 'latest';
const SMALL_BODY_LIMIT = 1024 * 1024;
const API_TIMEOUT_MS = 30_000;
const NPM_TIMEOUT_MS = 10_000;
const NPM_PACKAGE = '@grigdesk/dsh';
const NPM_REGISTRY = 'https://registry.npmjs.org';
const STABLE_VERSION = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u;

/**
 * Внешний Harness допускает версии-кандидаты, включая rc.N. Неизвестный
 * номер не доказывает ни обновление, ни откат и не ломает каталог чатов.
 * Ограничение minServerVersion по-прежнему проверяет версия GrigDesk.
 */
export function compareHarnessVersions(left: string, right: string): number | null {
  const a = semver.parse(left);
  const b = semver.parse(right);

  return a && b ? a.compare(b) : null;
}

export interface DeepSeekReleaseResolveOptions {
  /** По умолчанию — EvilDevRu/grigdesk-dsh. */
  repository?: string;
  /** Явный тег GitHub; без него выбирается версия пакета с npm dist-tag latest. */
  tag?: string;
  /** Подтверждённый в карточке тег должен совпасть с текущим npm latest. */
  expectedTag?: string;
  platform?: string;
  arch?: string;
  hostContract: DeepSeekHostContract;
  /** Установщик фильтрует выпуск по фактическому режиму GLM до скачивания. */
  glmMode?: DeepSeekHostContract['glm']['mode'];
  serverVersion: string;
  /** Инъекция транспорта для тестов; по умолчанию используется изолированный HTTP. */
  fetch?: typeof globalThis.fetch;
  downloadOrigin?: string;
  npmRegistry?: string;
  signal?: AbortSignal;
  compare?: (left: string, right: string) => number;
}

interface ResolvedHarnessRelease {
  manifest: DeepSeekReleaseManifest;
  asset: DeepSeekReleaseAsset;
}

function invalid(code: string, message: string): never {
  throw Object.assign(new Error(message), { code });
}

/**
 * Сервер читает только небольшие документы с версиями и совместимостью.
 * Лимит действует также при подстановке транспорта в тестах.
 */
async function readSmallBody(response: Response, source: string): Promise<string> {
  if (!response.ok) {
    invalid('deepseek_release_download_failed', `${source}: HTTP ${response.status}`);
  }

  const text = await response.text();

  if (Buffer.byteLength(text) > SMALL_BODY_LIMIT) {
    invalid('deepseek_release_manifest_invalid', `${source}: ответ превышает предел размера`);
  }

  return text;
}

/**
 * Таймаут ограничивает каждый запрос, а отмена останавливает всю операцию.
 * Один и тот же сигнал действует до чтения всех байтов ответа.
 */
function requestSignal(timeoutMs: number, signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);

  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

/**
 * Заявленный в manifest допуск отсеивает неподходящие релизы до скачивания.
 * Установщик сверяет фактический допуск по метаданным самого файла.
 */
function assertAssetGlmAdmission(
  asset: DeepSeekReleaseAsset,
  mode: DeepSeekReleaseResolveOptions['glmMode'],
) {
  if (mode && !asset.glm.admission.includes(mode)) {
    invalid('deepseek_glm_unadmitted', `Выпуск Harness не имеет допуска GLM для режима ${mode}`);
  }
}

/**
 * Отбор сверяет платформу, контракт, версию сервера и требуемый допуск до скачивания.
 * Обычная установка и откат используют те же требования к совместимости.
 */
function compatibleAsset(manifest: DeepSeekReleaseManifest, options: DeepSeekReleaseResolveOptions) {
  assertDeepSeekReleaseHostContract(manifest.hostContract, options.hostContract);
  assertDeepSeekReleaseMinServerVersion(
    manifest.minServerVersion, options.serverVersion, options.compare ?? compareProductVersions,
  );

  const asset = selectDeepSeekReleaseAsset(
    manifest, options.platform ?? process.platform, options.arch ?? process.arch,
  );

  assertAssetGlmAdmission(asset, options.glmMode);

  return asset;
}

/**
 * Изолированный транспорт ограничивает DNS и размер ответов с метаданными.
 * Явный fetch позволяет тестам подставлять свои ответы без внешней сети.
 */
async function fetchSmall(
  url: string,
  options: DeepSeekReleaseResolveOptions,
  timeoutMs: number,
  init: RequestInit = {},
  source = 'GitHub',
): Promise<string> {
  const request = { ...init, signal: requestSignal(timeoutMs, options.signal) };
  const response = options.fetch ? await options.fetch(url, request)
    : await isolatedFetchWithLimits(url, request, { timeoutMs, maxBytes: SMALL_BODY_LIMIT });

  return readSmallBody(response, source);
}

/**
 * Реестр определяет версию обычной установки и обновления. Проверяем имя пакета
 * и стабильный номер до того, как построить адрес релиза с его бинарником.
 */
async function resolveNpmTag(options: DeepSeekReleaseResolveOptions, explicitTag?: string): Promise<string> {
  const selector = explicitTag ? explicitTag.slice(1) : LATEST_RELEASE;
  const url = new URL(`/${encodeURIComponent(NPM_PACKAGE)}/${encodeURIComponent(selector)}`,
    options.npmRegistry ?? NPM_REGISTRY);
  const body = await fetchSmall(url.href, options, NPM_TIMEOUT_MS, { redirect: 'error' }, 'Реестр npm');
  const metadata = JSON.parse(body) as {
    name?: unknown;
    version?: unknown;
    grigdeskDshProtocol?: unknown;
  } | null;
  const version = metadata?.version;

  if (metadata?.name !== NPM_PACKAGE || typeof version !== 'string'
    || (explicitTag ? `v${version}` !== explicitTag : !STABLE_VERSION.test(version))) {
    invalid('deepseek_release_invalid', `Не удалось подтвердить выпуск ${NPM_PACKAGE}@${selector}`);
  }
  if (metadata.grigdeskDshProtocol !== 2) {
    invalid('deepseek_package_protocol', 'Выпуск @grigdesk/dsh не объявляет grigdeskDshProtocol 2');
  }

  return `v${version}`;
}

/**
 * Номер из npm или явный тег указывает на один GitHub Release.
 * Для npm-версии манифест должен подтвердить номер и совместимость платформенного файла.
 */
export async function resolveHarnessRelease(
  options: DeepSeekReleaseResolveOptions,
): Promise<ResolvedHarnessRelease> {
  const repository = options.repository ?? distribution.repository;
  const downloadOrigin = options.downloadOrigin ?? DEEPSEEK_RELEASE_DOWNLOAD_ORIGIN;
  const explicitTag = options.tag && options.tag !== LATEST_RELEASE ? options.tag : undefined;

  if (explicitTag && !/^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(explicitTag)) {
    invalid('deepseek_release_invalid', 'Тег Harness должен соответствовать точной версии npm');
  }

  const tag = await resolveNpmTag(options, explicitTag);

  if (options.expectedTag && tag !== options.expectedTag) {
    invalid('preparation_changed', 'Версия Harness в npm изменилась, подтвердите обновление заново');
  }

  const manifestUrl = new URL(`${repository}/releases/download/${tag}/${DEEPSEEK_RELEASE_MANIFEST_FILE}`,
    downloadOrigin);
  const manifestBody = await fetchSmall(manifestUrl.href, options, API_TIMEOUT_MS);
  const manifest = decodeDeepSeekReleaseManifest(JSON.parse(manifestBody));

  if (manifest.tag !== tag) {
    invalid('deepseek_release_manifest_invalid', `Manifest относится к ${manifest.tag}, а ожидался ${tag}`);
  }

  const asset = compatibleAsset(manifest, options);

  if (`v${asset.binaryVersion}` !== tag) {
    invalid('deepseek_release_manifest_invalid', 'Версия бинарника Harness не совпадает с версией в npm');
  }

  return { manifest, asset };
}
