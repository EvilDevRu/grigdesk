import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import type { DeepSeekHostContract } from '../../../../shared/chat/deepSeekBinary.ts';
import { removePrivateTree } from '../../../../shared/node/files.ts';
import {
  assertDeepSeekReleaseAssetDigest,
  assertDeepSeekReleaseDownloadUrl,
  assertDeepSeekReleaseHostContract,
  assertDeepSeekReleaseMinServerVersion,
  createSha256Counter,
  decodeDeepSeekReleaseManifest,
  decodeHarnessCatalogIndex,
  DEEPSEEK_RELEASE_API_BASE,
  DEEPSEEK_RELEASE_DOWNLOAD_ORIGIN,
  DEEPSEEK_RELEASE_MANIFEST_FILE,
  parseDeepSeekSha256Sidecar,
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
const CATALOG_TIMEOUT_MS = 5_000;
const DOWNLOAD_IDLE_TIMEOUT_MS = 90_000;
const DOWNLOAD_PROGRESS_INTERVAL_MS = 1000;

export interface DeepSeekReleaseResolveOptions {
  /** По умолчанию — EvilDevRu/grigdesk-dsh. */
  repository?: string;
  /** Тег релиза; без него — последний stable Release (releases/latest). */
  tag?: string;
  platform?: string;
  arch?: string;
  hostContract: DeepSeekHostContract;
  /** Установщик фильтрует выпуск по фактическому режиму GLM до скачивания. */
  glmMode?: DeepSeekHostContract['glm']['mode'];
  serverVersion: string;
  /** Инъекция транспорта для тестов; по умолчанию глобальный fetch. */
  fetch?: typeof globalThis.fetch;
  apiBase?: string;
  downloadOrigin?: string;
  catalog?: readonly string[];
  signal?: AbortSignal;
  compare?: (left: string, right: string) => number;
  /** Токен GitHub только для вызовов API (лимит 60 запросов в час без него); загрузки идут без него. */
  apiToken?: string;
}

export interface DeepSeekReleaseSourceOptions extends DeepSeekReleaseResolveOptions {
  stagingDir: string;
  downloadIdleTimeoutMs?: number;
  resolved?: ResolvedHarnessRelease;
  onDownloadProgress?: (receivedBytes: number, totalBytes: number) => Promise<void>;
}

interface ResolvedHarnessRelease {
  manifest: DeepSeekReleaseManifest;
  asset: DeepSeekReleaseAsset;
  fileUrl: string;
  sidecarUrl: string;
}

export interface DeepSeekReleaseDownload {
  manifest: DeepSeekReleaseManifest;
  asset: DeepSeekReleaseAsset;
  /** Приватная копия ELF в staging; установщик проверяет её как любой candidate. */
  file: string;
  staging: string;
  cleanup(): Promise<void>;
}

interface GitHubReleaseAsset {
  name: string;
  size: number;
  url: string;
}

interface GitHubRelease {
  tag: string;
  prerelease: boolean;
  assets: GitHubReleaseAsset[];
}

function invalid(code: string, message: string): never {
  throw Object.assign(new Error(message), { code });
}

/**
 * Ответ GitHub недоверенный: читаются только поля, необходимые для выбора актива.
 * Ссылки на загрузки остаются строками до отдельной проверки принадлежности github.com.
 */
function decodeGitHubRelease(value: unknown): GitHubRelease {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    invalid('deepseek_release_invalid', 'Ответ GitHub не описывает релиз');
  }

  const record = value as Record<string, unknown>;
  const assets = Array.isArray(record.assets) ? record.assets : [];
  const decoded = assets.map((entry) => {
    const item = entry as Record<string, unknown>;

    return {
      name: String(item.name ?? ''),
      size: Number(item.size),
      url: String(item.browser_download_url ?? ''),
    };
  });

  if (typeof record.tag_name !== 'string' || !record.tag_name) {
    invalid('deepseek_release_invalid', 'Ответ GitHub не содержит тег релиза');
  }

  return {
    tag: record.tag_name,
    prerelease: record.prerelease === true,
    assets: decoded,
  };
}

/**
 * Малые тела (manifest, sidecar) читаются целиком с жёстким пределом размера:
 * документ GitHub не может заставить потребителя выделить память под ELF.
 */
async function readSmallBody(response: Response): Promise<string> {
  if (!response.ok) {
    invalid('deepseek_release_download_failed', `GitHub ответил ${response.status}`);
  }

  const text = await response.text();

  if (Buffer.byteLength(text) > SMALL_BODY_LIMIT) {
    invalid('deepseek_release_manifest_invalid', 'Ответ GitHub превышает предел размера');
  }

  return text;
}

/**
 * ELF грузится потоком в приватный файл: sha256 считается на лету, превышение заявленного
 * размера обрывает загрузку, а недобор обнаруживается сверкой digest после завершения потока.
 * Таймер ограничивает ожидание заголовков и паузы между порциями данных.
 */
async function downloadToFile(
  fetcher: typeof globalThis.fetch,
  url: string,
  target: string,
  expectedSize: number,
  idleTimeoutMs: number,
  signal?: AbortSignal,
  onProgress?: (receivedBytes: number) => Promise<void>,
): Promise<{ sha256: string; size: number }> {
  const idle = new AbortController();
  const downloadSignal = signal ? AbortSignal.any([signal, idle.signal]) : idle.signal;
  const idleTimer = setTimeout(() => {
    idle.abort(Object.assign(new Error('Загрузка Harness остановилась: сервер перестал передавать данные.'), {
      code: 'deepseek_release_download_timeout',
    }));
  }, idleTimeoutMs).unref();

  try {
    await onProgress?.(0);

    const response = await fetcher(url, {
      redirect: 'follow',
      signal: downloadSignal,
      headers: {
        Accept: 'application/octet-stream',
      },
    });

    if (!response.ok || !response.body) {
      invalid('deepseek_release_download_failed',
        `Загрузка ${path.basename(url)} ответила ${response.status}`);
    }

    idleTimer.refresh();

    const counter = createSha256Counter();
    let lastProgressAt = -Infinity;
    const limiter = new Transform({
      /**
       * Сбрасываем таймер после данных в пределах ожидаемого размера.
       * Частичный файл остаётся в staging до проверки контрольной суммы.
       */
      transform(chunk: Buffer, _encoding, callback) {
        counter.update(chunk);

        if (counter.size > expectedSize) {
          callback(Object.assign(new Error('GitHub передал больше байт, чем заявлено в manifest'), {
            code: 'deepseek_release_digest_mismatch',
          }));

          return;
        }

        if (chunk.length) {
          idleTimer.refresh();
        }

        const now = performance.now();

        if (onProgress && chunk.length && now - lastProgressAt >= DOWNLOAD_PROGRESS_INTERVAL_MS) {
          lastProgressAt = now;
          void onProgress(counter.size).then(() => callback(null, chunk), callback);

          return;
        }

        callback(null, chunk);
      },
    });
    const body = Readable.fromWeb(
      response.body as import('node:stream/web').ReadableStream<Uint8Array>,
    );
    const output = createWriteStream(target, {
      flags: 'wx',
      mode: 0o700,
    });

    await pipeline(body, limiter, output, { signal: downloadSignal });

    return counter.digest();
  } catch (error) {
    signal?.throwIfAborted();
    idle.signal.throwIfAborted();

    throw error;
  } finally {
    clearTimeout(idleTimer);
  }
}

/**
 * Один актив релиза выбирается по имени; отсутствие — явный отказ с перечнем имеющихся.
 */
function releaseAsset(release: GitHubRelease, name: string): GitHubReleaseAsset {
  const asset = release.assets.find((entry) => entry.name === name);

  if (!asset || !asset.url) {
    invalid('deepseek_release_asset_missing', `В релизе ${release.tag} нет актива ${name}`);
  }

  return asset;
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
 * Один и тот же отбор применяется к снимку сайта и точному релизу GitHub.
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
 * Изолированный транспорт ограничивает DNS и размер JSON, sidecar и ответов API.
 * Явный fetch позволяет тестам подставлять свои ответы без внешней сети.
 */
async function fetchSmall(
  url: string,
  options: DeepSeekReleaseResolveOptions,
  timeoutMs: number,
  init: RequestInit = {},
): Promise<string> {
  const request = { ...init, signal: requestSignal(timeoutMs, options.signal) };
  const response = options.fetch ? await options.fetch(url, request)
    : await isolatedFetchWithLimits(url, request, { timeoutMs, maxBytes: SMALL_BODY_LIMIT });

  return readSmallBody(response);
}

/**
 * Снимок даёт manifest и имя актива. Адрес загрузки строится из известного
 * origin, репозитория и стабильного тега, которые приходят из конфигурации поставки.
 */
async function resolveFromCatalog(
  origin: string, options: DeepSeekReleaseResolveOptions,
): Promise<ResolvedHarnessRelease | undefined> {
  const body = await fetchSmall(new URL('/api/harness/v1/index.json', origin).href, options,
    CATALOG_TIMEOUT_MS, { redirect: 'error' });
  const catalog = decodeHarnessCatalogIndex(JSON.parse(body));
  const repository = options.repository ?? distribution.repository;
  const downloadOrigin = options.downloadOrigin ?? DEEPSEEK_RELEASE_DOWNLOAD_ORIGIN;

  for (const manifest of catalog.releases) {
    let asset: DeepSeekReleaseAsset;

    try {
      asset = compatibleAsset(manifest, options);
    } catch {
      continue;
    }

    const base = `${downloadOrigin}${repository}/releases/download/${manifest.tag}/`;
    const fileUrl = base + asset.file;

    return {
      manifest,
      asset,
      fileUrl,
      sidecarUrl: fileUrl + '.sha256',
    };
  }
}

/**
 * Явный тег доступен как отдельный GitHub Release, в том числе pre-release.
 * При latest GitHub служит резервом, когда ни один каталог не дал подходящей версии.
 */
export async function resolveHarnessRelease(
  options: DeepSeekReleaseResolveOptions,
): Promise<ResolvedHarnessRelease> {
  const repository = options.repository ?? distribution.repository;
  const apiBase = options.apiBase ?? DEEPSEEK_RELEASE_API_BASE;
  const downloadOrigin = options.downloadOrigin ?? DEEPSEEK_RELEASE_DOWNLOAD_ORIGIN;
  const latest = !options.tag || options.tag === LATEST_RELEASE;

  if (latest) {
    const origins = options.catalog ?? (options.apiBase ? [] : distribution.catalog);

    for (const origin of origins) {
      try {
        const selected = await resolveFromCatalog(origin, options);

        if (selected) {
          return selected;
        }
      } catch {
        options.signal?.throwIfAborted();
      }
    }
  }

  const releasePath = latest ? 'releases/latest' : `releases/tags/${encodeURIComponent(options.tag!)}`;
  const releaseUrl = `${apiBase}/repos/${repository}/${releasePath}`;
  const releaseBody = await fetchSmall(releaseUrl, options, API_TIMEOUT_MS, {
    redirect: 'error',
    headers: {
      Accept: 'application/vnd.github+json',
      ...(options.apiToken ? { Authorization: `Bearer ${options.apiToken}` } : {}),
    },
  });
  const release = decodeGitHubRelease(JSON.parse(releaseBody));

  if ((!latest && release.tag !== options.tag) || (latest && release.prerelease)) {
    invalid('deepseek_release_invalid', 'GitHub вернул релиз другого канала или тега');
  }

  const manifestAsset = releaseAsset(release, DEEPSEEK_RELEASE_MANIFEST_FILE);

  assertDeepSeekReleaseDownloadUrl(manifestAsset.url, repository, downloadOrigin);

  const manifestBody = await fetchSmall(manifestAsset.url, options, API_TIMEOUT_MS);
  const manifest = decodeDeepSeekReleaseManifest(JSON.parse(manifestBody));

  if (manifest.tag !== release.tag) {
    invalid('deepseek_release_manifest_invalid',
      `Manifest относится к ${manifest.tag}, а релиз — к ${release.tag}`);
  }

  const asset = compatibleAsset(manifest, options);
  const fileUrl = releaseAsset(release, asset.file).url;
  const sidecarUrl = releaseAsset(release, `${asset.file}.sha256`).url;

  assertDeepSeekReleaseDownloadUrl(fileUrl, repository, downloadOrigin);
  assertDeepSeekReleaseDownloadUrl(sidecarUrl, repository, downloadOrigin);

  return {
    manifest,
    asset,
    fileUrl,
    sidecarUrl,
  };
}

/**
 * Поток ELF сверяется с manifest и sidecar. Staging удаляется при ошибке или отмене.
 * Файлы выбранной установки здесь не открываются и не меняются.
 */
export async function fetchDeepSeekRelease(
  options: DeepSeekReleaseSourceOptions,
): Promise<DeepSeekReleaseDownload> {
  const { manifest, asset, fileUrl, sidecarUrl } = options.resolved ?? await resolveHarnessRelease(options);

  if (options.resolved) {
    assertAssetGlmAdmission(asset, options.glmMode);
  }

  const sidecarBody = await fetchSmall(sidecarUrl, options, API_TIMEOUT_MS);
  const sidecar = parseDeepSeekSha256Sidecar(sidecarBody, asset.file);
  const staging = await fs.mkdtemp(path.join(options.stagingDir, '.deepseek-download-'));
  const cleanup = async () => removePrivateTree(staging);

  try {
    await fs.chmod(staging, 0o700);

    const file = path.join(staging, 'deepseek');
    const onProgress = options.onDownloadProgress;
    const digest = await downloadToFile(
      options.fetch ?? globalThis.fetch, fileUrl, file, asset.size,
      options.downloadIdleTimeoutMs ?? DOWNLOAD_IDLE_TIMEOUT_MS, options.signal,
      onProgress ? (received) => onProgress(received, asset.size) : undefined,
    );

    assertDeepSeekReleaseAssetDigest(asset, sidecar, digest);

    return {
      manifest,
      asset,
      file,
      staging,
      cleanup,
    };
  } catch (error) {
    await cleanup();

    throw error;
  }
}
