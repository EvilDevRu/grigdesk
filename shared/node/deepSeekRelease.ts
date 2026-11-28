import { createHash } from 'node:crypto';

import {
  decodeDeepSeekHostContract, type DeepSeekHostContract,
} from '../chat/deepSeekBinary.ts';
import { contractDecoders } from '../lib/contractDecoders.ts';

export const DEEPSEEK_RELEASE_REPOSITORY = 'EvilDevRu/grigdesk-dsh';
export const DEEPSEEK_RELEASE_MANIFEST_FILE = 'manifest.json';
export const DEEPSEEK_RELEASE_API_BASE = 'https://api.github.com';
export const DEEPSEEK_RELEASE_DOWNLOAD_ORIGIN = 'https://github.com/';

function invalid(code: string, message: string): never {
  throw Object.assign(new Error(message), { code });
}

const decoders = contractDecoders(() => invalid(
  'deepseek_release_manifest_invalid', 'Недоверенный manifest поставки DeepSeek',
));
const {
  boolean, listOf, nonemptyText, nullable, objectOf, oneOf, positiveInteger, record, sha256Text, text,
} = decoders;

const decodeAsset = objectOf({
  file: nonemptyText,
  platform: nonemptyText,
  arch: nonemptyText,
  sha256: sha256Text,
  size: positiveInteger,
  packageId: sha256Text,
  buildId: sha256Text,
  binaryVersion: nonemptyText,
  upstreamVersion: nonemptyText,
  workerNode: objectOf({
    version: nonemptyText,
    abi: nonemptyText,
  }),
  capabilities: objectOf({
    web: boolean,
    acp: boolean,
    settingsWeb: boolean,
    settingsAcp: boolean,
  }),
  glm: objectOf({
    profileRevision: nonemptyText,
    policyRevision: nonemptyText,
    admission: listOf(oneOf('api', 'coding-plan')),
  }),
});
const decodeManifest = objectOf({
  format: oneOf(1),
  tag: nonemptyText,
  createdAt: text,
  // CI dsh публикует release без --min-server-version: null означает «минимума нет».
  minServerVersion: nullable(text),
  // Сырая запись: host-контракт декодируется отдельным декодером сервера ниже.
  hostContract: record,
  assets: listOf(decodeAsset),
});

export type DeepSeekReleaseAsset = ReturnType<typeof decodeAsset>;
export type DeepSeekReleaseManifest = Omit<ReturnType<typeof decodeManifest>, 'hostContract'> & {
  hostContract: DeepSeekHostContract;
};

/**
 * Manifest — недоверенный документ из сети: форма проверяется до любого файлового эффекта.
 * Host-контракт внутри декодируется тем же декодером, что и локальный файл сервера.
 */
export function decodeDeepSeekReleaseManifest(value: unknown): DeepSeekReleaseManifest {
  const manifest = decodeManifest(value, 'manifest');
  let hostContract: DeepSeekHostContract;

  try {
    hostContract = decodeDeepSeekHostContract(manifest.hostContract);
  } catch {
    // Внутренний декодер называет metadata; для потребителя это всё равно недоверенный manifest.
    invalid('deepseek_release_manifest_invalid', 'Недоверенный manifest поставки DeepSeek: host-контракт');
  }

  if (manifest.assets.length === 0) {
    invalid('deepseek_release_manifest_invalid', 'Manifest поставки DeepSeek не содержит активов');
  }

  return {
    ...manifest,
    hostContract,
  };
}

const stableTag = /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u;
const decodeCatalog = objectOf({
  schemaVersion: oneOf(1),
  generatedAt: nonemptyText,
  releases: listOf(record),
});

/**
 * Снимок сайта содержит упорядоченные stable manifest формата dsh.
 * Дубликаты и неподдерживаемые версии схемы делают весь снимок недействительным.
 */
export function decodeHarnessCatalogIndex(value: unknown) {
  const catalog = decodeCatalog(value, 'catalog');
  const releases = catalog.releases.map(decodeDeepSeekReleaseManifest);
  const tags = releases.map(({ tag }) => tag);

  if (!Number.isFinite(Date.parse(catalog.generatedAt))
    || tags.some((tag) => !stableTag.test(tag)) || new Set(tags).size !== tags.length) {
    invalid('deepseek_release_catalog_invalid', 'Недействительный каталог DeepSeek Harness');
  }

  return { ...catalog, releases };
}

/**
 * Имя актива — часть контракта релиза dsh: ровно так release называет файлы на GitHub,
 * а sidecar получает к нему суффикс .sha256. Потребитель и CI строят имя одной функцией.
 */
export function deepSeekReleaseAssetName(platform: string, arch: string): string {
  const extension = platform === 'win32' ? '.exe' : '';

  return `dsh-${platform}-${arch}${extension}`;
}

/**
 * Поставка выбирается строго по платформе и архитектуре потребителя: чужой ELF не предлагается
 * даже при его наличии в релизе. Старое имя допускается для закреплённых выпусков.
 */
export function selectDeepSeekReleaseAsset(
  manifest: DeepSeekReleaseManifest,
  platform: string,
  arch: string,
): DeepSeekReleaseAsset {
  const file = deepSeekReleaseAssetName(platform, arch);
  const legacy = file.replace(/^dsh-/u, 'deepseek-');
  const matchesTarget = (entry: DeepSeekReleaseAsset) => entry.platform === platform && entry.arch === arch;
  const asset = manifest.assets.find((entry) => entry.file === file && matchesTarget(entry))
    ?? manifest.assets.find((entry) => entry.file === legacy && matchesTarget(entry));

  if (!asset) {
    invalid('deepseek_release_asset_missing',
      `В релизе ${manifest.tag} нет поставки DeepSeek для ${platform}/${arch}`);
  }

  return asset;
}

/**
 * Sidecar dsh имеет вид «<sha256>  <file>»; принимается и голый sha256 без имени.
 * Другой файл или второй sha256 делают sidecar недействительным.
 */
export function parseDeepSeekSha256Sidecar(content: string, file: string): string {
  const match = /^([a-f0-9]{64})(?:[ \t]+\*?(.+))?$/u.exec(content.trim());

  if (!match || match[2] !== undefined && match[2].trim() !== file) {
    invalid('deepseek_release_sha256_invalid', `Sidecar sha256 не описывает ${file}`);
  }

  return match[1]!;
}

/**
 * Manifest собран против снимка host-контракта GrigDesk. Публикация разрешена только при
 * совпадении декодированных требований: иначе ELF собран для другого потребителя.
 * Оба объекта уже прошли один декодер, поэтому сравнение ключей устойчиво к порядку.
 */
export function assertDeepSeekReleaseHostContract(
  release: DeepSeekHostContract,
  local: DeepSeekHostContract,
): void {
  const same = JSON.stringify(release) === JSON.stringify(local);

  if (!same) {
    invalid('deepseek_release_host_contract_mismatch',
      'Поставка DeepSeek собрана для другого host-контракта GrigDesk');
  }
}

/**
 * Минимальная версия сервера задана manifest; null из CI означает отсутствие минимума.
 * Сравнение передаёт вызывающий, чтобы semver-правила сервера оставались в одном месте.
 */
export function assertDeepSeekReleaseMinServerVersion(
  minServerVersion: string | null,
  serverVersion: string,
  compare: (left: string, right: string) => number,
): void {
  if (minServerVersion === null) {
    return;
  }

  if (compare(serverVersion, minServerVersion) < 0) {
    invalid('deepseek_release_server_too_old',
      `Поставка DeepSeek требует GrigDesk не ниже ${minServerVersion}`);
  }
}

/**
 * Загруженные байты сверяются и с manifest, и с sidecar: все три источника обязаны совпасть
 * и по sha256, и по размеру. Расхождение любого источника — отказ до передачи установщику.
 */
export function assertDeepSeekReleaseAssetDigest(
  asset: DeepSeekReleaseAsset,
  sidecarSha256: string,
  actual: { sha256: string; size: number },
): void {
  if (asset.sha256 !== sidecarSha256 || actual.sha256 !== asset.sha256 || actual.size !== asset.size) {
    invalid('deepseek_release_digest_mismatch',
      `Загруженный ${asset.file} не совпал с sha256 релиза`);
  }
}

/**
 * Начальный URL загрузки обязан лежать в каталоге загрузок того же репозитория на github.com:
 * ответ API недоверенный и не может отправить потребителя на посторонний хост. Редиректы
 * GitHub на свой CDN выполняет уже сам fetch.
 */
export function assertDeepSeekReleaseDownloadUrl(
  url: string,
  repository: string,
  origin: string = DEEPSEEK_RELEASE_DOWNLOAD_ORIGIN,
): void {
  const prefix = `${origin}${repository}/releases/download/`;

  if (!url.startsWith(prefix) || url.includes('?') || url.includes('#')) {
    invalid('deepseek_release_url_invalid', 'Актив релиза DeepSeek лежит вне github.com');
  }
}

/**
 * Поточный sha256: ELF занимает сотни мегабайт и не должен целиком попадать в память.
 * Счётчик байт останавливает загрузку, как только сервер прислал больше заявленного.
 */
export function createSha256Counter() {
  const hash = createHash('sha256');
  let bytes = 0;

  return {
    update(chunk: Buffer | string): void {
      hash.update(chunk);
      bytes += chunk.length;
    },
    digest(): { sha256: string; size: number } {
      return {
        sha256: hash.digest('hex'),
        size: bytes,
      };
    },
    get size(): number {
      return bytes;
    },
  };
}
