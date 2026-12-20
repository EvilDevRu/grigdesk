import {
  decodeDeepSeekHostContract, type DeepSeekHostContract,
} from '../chat/deepSeekBinary.ts';
import { contractDecoders } from '../lib/contractDecoders.ts';

export const DEEPSEEK_RELEASE_MANIFEST_FILE = 'manifest.json';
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

/**
 * Manifest должен содержать актив под именем, которое выбирает npm-пакет.
 * Совпадение имени не заменяет проверку полей платформы и архитектуры.
 */
export function selectDeepSeekReleaseAsset(
  manifest: DeepSeekReleaseManifest,
  platform: string,
  arch: string,
): DeepSeekReleaseAsset {
  const extension = platform === 'win32' ? '.exe' : '';
  const file = `dsh-${platform}-${arch}${extension}`;
  const asset = manifest.assets.find((entry) =>
    entry.file === file && entry.platform === platform && entry.arch === arch);

  if (!asset) {
    invalid('deepseek_release_asset_missing',
      `В релизе ${manifest.tag} нет поставки DeepSeek для ${platform}/${arch}`);
  }

  return asset;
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
