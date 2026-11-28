import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import {
  assertDeepSeekHostCompatibility,
  decodeDeepSeekHostContract,
  decodeDeepSeekRuntimeInfo,
  type DeepSeekHostContract,
  type DeepSeekRuntimeInfo,
} from '../../../../shared/chat/deepSeekBinary.ts';
import {
  acquireInstallLock,
  approveInstallReceipt,
  assertInstallFileUnchanged,
  copyInstallFile,
  lstatOrNull,
  readInstallReceipt,
  snapshotInstalledFile,
  type PreviousInstall,
} from '../../../../shared/node/binaryInstall.ts';
import { removePrivateTree, syncDirectory } from '../../../../shared/node/files.ts';
import { assertDeepSeekGlmApiAdmission } from '../../../../shared/node/glmCompatibility.ts';
import { sha256File } from '../../../../shared/node/hash.ts';

import { deepSeekFallbackMarker, deepSeekSelectionMarker } from './distribution.ts';

const run = promisify(execFile);
const receiptSuffix = '.grigdesk-deepseek.json';
const snapshotPolicy = {
  invalid: () => new Error('Проверенная копия DeepSeek изменилась во время проб'),
  fields: ['ino', 'size', 'mode', 'mtimeNs', 'ctimeNs'],
};

export type { PreviousInstall };

export interface InstallOptions {
  binary: string;
  target: string;
  hostContract: string | DeepSeekHostContract;
  expectedSha256?: string;
  currentSha256?: string | null;
  bundledJournalWrite?: number;
  activateOverride?: string;
  signal?: AbortSignal;
  releasesDir: string;
  /** Фактический режим GLM потребителя; без флага — режим из host-контракта. */
  glmMode?: 'api' | 'coding-plan';
}

export interface InstallResult {
  packageId: string;
  sha256: string;
  previous: string | null;
  memory: 'unknown' | 'continues' | 'resets';
  version: string;
}

export interface InstallHooks {
  copy?: typeof copyInstallCandidate;
  publish?: typeof fs.rename;
}

/**
 * Квитанция лежит рядом с обычным файлом и связывает его с проверенными SHA.
 * Для удаления и замены действуют одинаковые требования к владельцу и правам.
 */
function deepSeekReceipt(target: string) {
  return readInstallReceipt({
    target,
    suffix: receiptSuffix,
    modeAllowed: (mode) => (mode & 0o077) === 0,
    exactKeys: false,
    invalid: () => new Error('Некорректный receipt установленного DeepSeek'),
  });
}

/**
 * Быстрая проверка для карточки: окончательную сверку квитанции и SHA
 * выполняет операция удаления под тем же lock, что и публикация.
 */
export async function hasDeepSeekReceipt(target: string): Promise<boolean> {
  const stat = await lstatOrNull(target);

  if (!stat?.isFile() || stat.uid !== process.getuid?.()) {
    return false;
  }

  const parent = await fs.realpath(path.dirname(target));
  const receipt = await deepSeekReceipt(path.join(parent, path.basename(target)));

  return receipt.approved.length > 0;
}

/**
 * Адаптер сохраняет сообщения об ошибках и формат candidate этого установщика.
 * Копированием обычного fd, закрытием и fsync владеет общий install core.
 */
export async function copyInstallCandidate(source: string, target: string): Promise<void> {
  const messages = {
    source: 'Candidate DeepSeek должен быть непустым обычным файлом',
    read: 'Копирование candidate DeepSeek оборвалось',
    write: 'Запись candidate DeepSeek оборвалась',
  };

  await copyInstallFile(source, target, {
    failure: (phase) => new Error(messages[phase]),
  });
}

/**
 * Пробы получают одноразовые home/cache и не наследуют ключи, loader или NODE_OPTIONS.
 * Даже metadata читаются только из закрытой копии, а не из исходного candidate.
 */
async function probe(binary: string, stage: string, args: string[], timeout: number): Promise<unknown> {
  const result = await run(binary, args, {
    cwd: stage,
    env: {
      PATH: '',
      LANG: 'C.UTF-8',
      HOME: path.join(stage, 'home'),
      GRIGDESK_HOME: path.join(stage, 'data'),
      DSH_HOME: path.join(stage, 'home'),
      TMPDIR: path.join(stage, 'tmp'),
    },
    timeout,
    maxBuffer: 64 * 1024,
  });

  if (result.stderr !== '') {
    throw new Error('Проба DeepSeek записала ошибку');
  }

  return JSON.parse(result.stdout);
}

/**
 * Установленный потребитель задаёт все требования. Admission сверяется по режиму
 * фактического потребителя (--glm-mode), а совместимость хоста — по контракту целиком:
 * рантайм службы всё равно требует admission выбранного режима на каждом запуске,
 * поэтому требование неиспользуемого режима избыточно и не добавляет защиты.
 * Декларация compatibility без совпадения с входами плагина не даёт права публикации.
 */
async function checkCandidate(
  binary: string,
  stage: string,
  contract: InstallOptions['hostContract'],
  glmMode?: InstallOptions['glmMode'],
): Promise<DeepSeekRuntimeInfo> {
  const info = decodeDeepSeekRuntimeInfo(await probe(binary, stage, ['--runtime-info', '--json'], 30000));
  const host = typeof contract === 'string'
    ? decodeDeepSeekHostContract(JSON.parse(await fs.readFile(contract, 'utf8'))) : contract;

  assertDeepSeekHostCompatibility(info, host);

  assertDeepSeekGlmApiAdmission(info, host, glmMode);

  const proof = await probe(binary, stage, [
    '--cache-dir', path.join(stage, 'cache'), '--verify', '--json',
  ], 120000) as Record<string, unknown>;

  if (proof.verified !== true || proof.packageId !== info.packageId || proof.glmPlugin !== true) {
    throw new Error('Проверка целостности DeepSeek не подтвердила поставку');
  }

  return info;
}

/**
 * Прежний target копируется без исполнения только после чтения своей квитанции.
 * Потребитель задаёт точный receipt policy; backup и metadata остаются его задачей.
 */
export async function previousInstall(target: string, stage: string): Promise<PreviousInstall> {
  const receipt = await deepSeekReceipt(target);

  return snapshotInstalledFile(receipt, stage, {
    copy: copyInstallCandidate,
    unknownTarget: () => new Error('Установщик не перезаписывает чужой target DeepSeek'),
  });
}

/**
 * Пустой маркер публикуется под блокировкой установки или удаления.
 * При смене активной копии готовим его в staging и публикуем одним link без замены.
 */
async function publishSelectionMarker(marker: string, stage?: string): Promise<void> {
  const current = await lstatOrNull(marker);

  if (current) {
    if (!current.isFile() || current.uid !== process.getuid?.() || (current.mode & 0o077) !== 0) {
      throw new Error('Некорректный маркер отключения прежней поставки DeepSeek');
    }

    return;
  }

  const file = stage ? path.join(stage, 'managed-selection') : marker;
  const handle = await fs.open(file, 'wx', 0o600);

  try {
    await handle.sync();
  } finally {
    await handle.close();
  }

  if (stage) {
    await fs.link(file, marker);
  }

  await syncDirectory(path.dirname(marker));
}

/**
 * Удаляется только подтверждённый исполняемый файл. Квитанция, резервы и
 * данные чатов остаются доступны при повторной установке.
 */
export async function uninstallBinary(options: {
  target: string;
  disableFallback: boolean;
  expectedSha256?: string | null;
  signal?: AbortSignal;
}): Promise<void> {
  const { signal, disableFallback } = options;

  signal?.throwIfAborted();

  if (!path.isAbsolute(options.target)) {
    throw new Error('Путь к установленному DeepSeek должен быть абсолютным');
  }

  const parent = await fs.realpath(path.dirname(options.target));
  const target = path.join(parent, path.basename(options.target));
  const lock = await acquireInstallLock(target);

  try {
    const before = await lstatOrNull(target);

    if (before) {
      const receipt = await deepSeekReceipt(target);
      const digest = before.isFile() ? await sha256File(target, signal) : null;

      if (!digest || before.uid !== process.getuid?.() || !receipt.approved.includes(digest)) {
        throw new Error('Установщик не удаляет чужой target DeepSeek');
      }
      if (options.expectedSha256 !== undefined && options.expectedSha256 !== digest) {
        throw new Error('Установленная поставка DeepSeek изменилась после подтверждения');
      }
    } else if (options.expectedSha256) {
      throw new Error('Установленная поставка DeepSeek исчезла после подтверждения');
    }

    signal?.throwIfAborted();

    if (disableFallback) {
      await publishSelectionMarker(deepSeekFallbackMarker(target));
    }

    if (before) {
      const after = await fs.lstat(target);

      if (before.dev !== after.dev || before.ino !== after.ino || before.ctimeMs !== after.ctimeMs) {
        throw new Error('Установленная поставка DeepSeek изменилась во время удаления');
      }

      await fs.unlink(target);
      await syncDirectory(parent);
    }
  } finally {
    await lock.release();
  }
}

/**
 * Резервный ELF хранится по SHA и повторно проверяется после записи или при переиспользовании.
 * Ни symlink, ни повреждённая прежняя копия не заменяются молча.
 */
export async function savePrevious(previous: PreviousInstall, releases: string): Promise<string | null> {
  if (!previous.snapshot || !previous.digest) {
    return null;
  }

  const directory = path.join(releases, previous.digest);

  await fs.mkdir(directory, { recursive: true, mode: 0o700 });

  for (const folder of [releases, directory]) {
    const stat = await fs.lstat(folder);

    if (!stat.isDirectory() || stat.uid !== process.getuid!() || (stat.mode & 0o077) !== 0) {
      throw new Error('Каталог резервных ELF должен принадлежать владельцу и иметь права 0700');
    }
  }

  const file = path.join(directory, 'deepseek');
  const stat = await lstatOrNull(file);

  if (!stat) {
    const temporary = path.join(directory, `.copy-${path.basename(path.dirname(previous.snapshot))}`);

    try {
      await copyInstallCandidate(previous.snapshot, temporary);

      if (await sha256File(temporary) !== previous.digest) {
        throw new Error('Резервная копия DeepSeek не совпала с предыдущим ELF');
      }

      await fs.rename(temporary, file);
      await syncDirectory(directory);
    } finally {
      await fs.rm(temporary, { force: true });
    }
  }

  const saved = await fs.lstat(file);

  if (!saved.isFile() || await sha256File(file) !== previous.digest) {
    throw new Error('Резервная копия DeepSeek не прошла проверку SHA');
  }

  return file;
}

/**
 * Общий CAS квитанции сохраняет старую и новую SHA перед публикацией executable.
 * Суффикс, права и сообщение остаются частью контракта этого установщика.
 */
export async function approveInstall(
  previous: PreviousInstall,
  digest: string,
  stage: string,
): Promise<void> {
  await approveInstallReceipt(previous, digest, stage, {
    suffix: receiptSuffix,
    mode: 0o600,
    changed: () => new Error('Установленный DeepSeek изменился во время проверки candidate'),
  });
}

/**
 * Установка проверяет отдельную копию до изменения команды потребителя.
 * Атомарный rename публикует ровно те байты, чьи пробы завершились успешно.
 */
export async function installBinary(
  options: InstallOptions,
  hooks: InstallHooks = {},
): Promise<InstallResult> {
  const paths = [options.binary, options.target, options.releasesDir];

  if (typeof options.hostContract === 'string') {
    paths.push(options.hostContract);
  }

  for (const value of paths) {
    if (!path.isAbsolute(value)) {
      throw new Error('Пути установщика DeepSeek должны быть абсолютными');
    }
  }

  options.signal?.throwIfAborted();

  const parent = await fs.realpath(path.dirname(options.target));
  const target = path.join(parent, path.basename(options.target));
  const lock = await acquireInstallLock(target);
  let stage: string | undefined;

  try {
    stage = await fs.mkdtemp(path.join(parent, '.deepseek-install-'));
    await fs.chmod(stage, 0o700);

    for (const directory of ['home', 'data', 'tmp', 'cache']) {
      await fs.mkdir(path.join(stage, directory), { mode: 0o700 });
    }

    const staged = path.join(stage, 'deepseek');

    await (hooks.copy ?? copyInstallCandidate)(options.binary, staged);

    const stamp = await fs.lstat(staged, { bigint: true });
    const digest = await sha256File(staged);
    if (options.expectedSha256 && options.expectedSha256 !== digest) {
      throw new Error('SHA-256 кандидата DeepSeek изменился после выбора поставки');
    }

    options.signal?.throwIfAborted();

    const info = await checkCandidate(staged, stage, options.hostContract, options.glmMode);

    await assertInstallFileUnchanged(staged, stamp, digest, snapshotPolicy);

    const old = await previousInstall(target, stage);
    if (options.currentSha256 !== undefined && options.currentSha256 !== old.digest) {
      throw new Error('Установленная поставка DeepSeek изменилась после выбора операции');
    }

    const oldInfo = old.snapshot
      ? decodeDeepSeekRuntimeInfo(await probe(old.snapshot, stage, ['--runtime-info', '--json'], 30000))
      : null;
    const previousCodec = oldInfo?.journal.write ?? options.bundledJournalWrite;
    const memory = previousCodec === undefined ? 'unknown'
      : info.journal.read.includes(previousCodec) ? 'continues' : 'resets';
    const previous = await savePrevious(old, options.releasesDir);

    await assertInstallFileUnchanged(staged, stamp, digest, snapshotPolicy);
    options.signal?.throwIfAborted();
    await approveInstall(old, digest, stage);
    await (hooks.publish ?? fs.rename)(staged, target);
    await syncDirectory(parent);

    if (options.activateOverride) {
      await publishSelectionMarker(deepSeekSelectionMarker(options.target, options.activateOverride), stage);
    }

    return {
      packageId: info.packageId,
      sha256: digest,
      previous,
      memory,
      version: info.binaryVersion,
    };
  } finally {
    try {
      if (stage) {
        await removePrivateTree(stage);
      }
    } finally {
      await lock.release();
    }
  }
}
