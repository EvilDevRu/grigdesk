import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import {
  decodeDeepSeekHostContract, decodeDeepSeekRuntimeInfo, type DeepSeekRuntimeInfo,
} from '../../shared/chat/deepSeekBinary.ts';
import {
  cleanupArtifacts, DEFAULT_ARTIFACT_RETENTION_MS, DEFAULT_KEEP_GENERATIONS,
  parseArtifactRetention, parseKeepGenerations,
} from '../../shared/node/artifactsCleanup.ts';
import { acquireDirectoryLock } from '../../shared/node/directoryLock.ts';
import { assertDeepSeekGlmApiAdmission } from '../../shared/node/glmCompatibility.ts';
import { sha256 } from '../../shared/node/hash.ts';
import { artifactsPath } from '../../shared/runtime/dataHome.ts';

const run = promisify(execFile);
const hostContractFile = fileURLToPath(new URL('../../server/deepseek-host-contract.json', import.meta.url));

export interface TestDeepSeekBinary {
  binary: string;
  cacheDir: string;
  info: DeepSeekRuntimeInfo;
}

/**
 * Тестовый ELF — всегда готовая поставка grigdesk-dsh: Release или локальная сборка dsh.
 * GrigDesk больше не собирает Harness, поэтому без явного пути набор не начинается,
 * а сборочные кэши исходников не создаются.
 */
function explicitBinary(variable: string): string {
  const value = process.env[variable];

  if (!value) {
    throw new Error(`Задайте ${variable}: абсолютный путь к готовому ELF поставки grigdesk-dsh `
      + '(Release EvilDevRu/grigdesk-dsh или ~/.cache/grigdesk-dsh/out/deepseek). '
      + 'GrigDesk не собирает Harness из исходников.');
  }

  if (!path.isAbsolute(value)) {
    throw new Error(`${variable} должен быть абсолютным путём`);
  }

  return path.resolve(value);
}

/**
 * Metadata и полный verify исполняются на готовом ELF с пустым PATH и без пользовательского HOME.
 * Один cache принадлежит конкретному файлу и переиспользуется всеми его настоящими процессами.
 */
async function checked(binary: string, cacheDir: string): Promise<TestDeepSeekBinary> {
  const metadata = await run(binary, ['--runtime-info', '--json'], {
    env: { PATH: '' },
    timeout: 30000,
  });
  const info = decodeDeepSeekRuntimeInfo(JSON.parse(metadata.stdout));
  const verified = await run(binary, ['--cache-dir', cacheDir, '--verify', '--json'], {
    env: { PATH: '' },
    timeout: 180000,
  });
  const proof = JSON.parse(verified.stdout);

  if (metadata.stderr || verified.stderr || proof.packageId !== info.packageId || proof.verified !== true) {
    throw new Error('Настоящий test DeepSeek binary не подтвердил integrity');
  }

  return {
    binary,
    cacheDir,
    info,
  };
}

/**
 * CI может хранить suite fixtures внутри темы, а общий pinned cache выбирать отдельно.
 * Явный root относится только к тестовым артефактам и не меняет default runtime приложения.
 */
export function deepSeekTestArtifactsRoot(): string {
  const directory = process.env.GRIGDESK_TEST_DEEPSEEK_ROOT
    ?? path.join(artifactsPath({ env: process.env, home: os.homedir() }), 'deepseek-binary');

  if (!path.isAbsolute(directory) || path.resolve(directory) === path.parse(directory).root) {
    throw new Error('Test DeepSeek root должен быть абсолютным');
  }

  return path.resolve(directory);
}

/**
 * Несуществующий cache разрешается через ближайшего существующего предка без создания папок.
 * Так ссылка внутри test root на внешний cache не разрешает helper менять внешнее дерево.
 */
async function resolvedTestPath(directory: string): Promise<string> {
  try {
    return await fs.realpath(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || path.dirname(directory) === directory) {
      throw error;
    }

    return path.join(await resolvedTestPath(path.dirname(directory)), path.basename(directory));
  }
}

/**
 * Cache по умолчанию привязан к байтам конкретного ELF: другой выпуск получает своё поколение,
 * а повторные запуски того же файла переиспользуют уже распакованный payload.
 */
function defaultCacheDir(root: string, binary: string): string {
  return path.join(root, 'explicit-cache', sha256(binary));
}

/**
 * Один настоящий ELF проверяется под lock своего cache и использует общий прогретый test root.
 * Уборка старых тестовых артефактов выполняется до первого запуска и не трогает сам ELF.
 */
async function ensureTestBinary(binary: string, cacheDir: string): Promise<TestDeepSeekBinary> {
  const root = deepSeekTestArtifactsRoot();
  const retention = process.env.GRIGDESK_TEST_DEEPSEEK_RETENTION;
  const generations = process.env.GRIGDESK_TEST_DEEPSEEK_KEEP_GENERATIONS;
  const olderThanMs = retention === undefined
    ? DEFAULT_ARTIFACT_RETENTION_MS : parseArtifactRetention(retention);
  const keepGenerations = generations === undefined
    ? DEFAULT_KEEP_GENERATIONS : parseKeepGenerations(generations);

  if (!path.isAbsolute(cacheDir)) {
    throw new Error('Test cache требует абсолютный путь');
  }

  const canonicalRoot = await resolvedTestPath(root);
  const canonicalDirectory = await resolvedTestPath(cacheDir);
  const relative = path.relative(canonicalRoot, canonicalDirectory);
  const internal = !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`);
  const lockPath = `${internal ? canonicalDirectory : canonicalRoot}.lock`;
  const protectedPaths = [canonicalDirectory, binary, await resolvedTestPath(binary)];

  await fs.mkdir(internal ? path.dirname(canonicalDirectory) : canonicalRoot, {
    recursive: true,
    mode: 0o700,
  });

  const lock = await acquireDirectoryLock(lockPath, { waitMs: 900000 });

  try {
    if (internal) {
      await fs.mkdir(canonicalDirectory, { recursive: true, mode: 0o700 });
      await fs.utimes(canonicalDirectory, new Date(), new Date());
    }

    const report = await cleanupArtifacts({
      root: canonicalRoot,
      scope: 'deepseek-tests',
      olderThanMs,
      keepGenerations,
      measureYoung: false,
      heldLock: { path: lockPath, owner: lock.owner },
      protectedPaths,
    });
    const deleted = report.entries.filter((entry) => entry.status === 'deleted');

    if (deleted.length) {
      process.stderr.write(`Уборка DeepSeek: удалено каталогов ${deleted.length}, `
        + `байт ${report.freedBytes}\n`);
    }

    if (report.errorCount) {
      const errors = report.entries.filter((entry) => entry.status === 'error')
        .map((entry) => `${entry.path}: ${entry.reason}`).join('; ');

      process.stderr.write(`Ошибка уборки DeepSeek: ${errors}\n`);

      throw new Error(`Уборка DeepSeek отказала: ${errors}`);
    }

    return await checked(binary, cacheDir);
  } finally {
    await lock.release();
  }
}

/**
 * Основной тестовый ELF приходит явно через GRIGDESK_TEST_DEEPSEEK_BINARY, cache — через
 * GRIGDESK_TEST_DEEPSEEK_CACHE_DIR (иначе свой на байты файла). Без пути набор не начинается:
 * неявная сборка из исходников снята вместе с пакетом сборки.
 */
export async function ensureTestDeepSeekBinary(): Promise<TestDeepSeekBinary> {
  const binary = explicitBinary('GRIGDESK_TEST_DEEPSEEK_BINARY');
  const cacheDir = process.env.GRIGDESK_TEST_DEEPSEEK_CACHE_DIR
    ?? defaultCacheDir(deepSeekTestArtifactsRoot(), binary);

  return await ensureTestBinary(binary, cacheDir);
}

/**
 * Пара A/B нужна сценариям замены ELF без рестарта. B — отдельный готовый ELF той же generation
 * (другой binaryVersion), его задаёт GRIGDESK_TEST_DEEPSEEK_BINARY_B; без него пара неполная.
 */
export async function ensureTestDeepSeekBinaryPair(): Promise<{
  a: TestDeepSeekBinary;
  b: TestDeepSeekBinary | null;
}> {
  const a = await ensureTestDeepSeekBinary();
  const second = process.env.GRIGDESK_TEST_DEEPSEEK_BINARY_B;

  if (!second) {
    return {
      a,
      b: null,
    };
  }

  const binary = explicitBinary('GRIGDESK_TEST_DEEPSEEK_BINARY_B');

  if (binary === a.binary) {
    return {
      a,
      b: a,
    };
  }

  return {
    a,
    b: await ensureTestBinary(binary, defaultCacheDir(deepSeekTestArtifactsRoot(), binary)),
  };
}

/**
 * Причина пропуска для node:test: пара доступна только со вторым ELF.
 * Тесты пары объявляют её в опции skip, поэтому отсутствие B видно в отчёте, а не молчит.
 */
export function testDeepSeekBinaryPairSkip(): string | false {
  if (!process.env.GRIGDESK_TEST_DEEPSEEK_BINARY) {
    return 'нужен GRIGDESK_TEST_DEEPSEEK_BINARY — внешний ELF';
  }

  return process.env.GRIGDESK_TEST_DEEPSEEK_BINARY_B
    ? false
    : 'нужен GRIGDESK_TEST_DEEPSEEK_BINARY_B — второй ELF той же generation';
}

/**
 * Допущенный ELF — готовая поставка с admission режима потребителя в metadata.
 * Режим берётся из host-контракта сервера, если не задан GRIGDESK_GLM_API_MODE;
 * проверка та же, что у установщика и рантайма.
 */
export async function ensureTestAdmittedDeepSeekBinary(): Promise<TestDeepSeekBinary> {
  const candidate = await ensureTestDeepSeekBinary();
  const host = decodeDeepSeekHostContract(JSON.parse(await fs.readFile(hostContractFile, 'utf8')));
  const mode = process.env.GRIGDESK_GLM_API_MODE ?? host.glm.mode;

  assertDeepSeekGlmApiAdmission(candidate.info, host, mode as typeof host.glm.mode);

  return candidate;
}

/**
 * Оба ELF пары допускаются по одному режиму: замена и откат не должны расширять admission.
 * Режим берётся из host-контракта сервера, если не задан GRIGDESK_GLM_API_MODE.
 */
export async function ensureTestAdmittedDeepSeekBinaryPair(): Promise<{
  a: TestDeepSeekBinary;
  b: TestDeepSeekBinary | null;
}> {
  const pair = await ensureTestDeepSeekBinaryPair();
  const host = decodeDeepSeekHostContract(JSON.parse(await fs.readFile(hostContractFile, 'utf8')));
  const mode = process.env.GRIGDESK_GLM_API_MODE ?? host.glm.mode;

  for (const candidate of [pair.a, pair.b]) {
    if (candidate) {
      assertDeepSeekGlmApiAdmission(candidate.info, host, mode as typeof host.glm.mode);
    }
  }

  return pair;
}

/**
 * Общие compiled тесты получают конфигурацию ELF и его проверенный распакованный payload.
 * Generation нужна только для closure/fixtures; production запускается исключительно через binary.
 */
export async function testDeepSeekBinarySelection() {
  const candidate = await ensureTestDeepSeekBinary();
  const packageRoot = path.join(candidate.cacheDir, 'packages', candidate.info.packageId);

  return {
    candidate,
    generation: path.join(packageRoot, 'generation'),
    worker: path.join(packageRoot, 'node'),
    config: {
      deepseekRuntimeMode: 'binary' as const,
      deepseekBin: candidate.binary,
      deepseekCacheDir: candidate.cacheDir,
    },
  };
}


if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);

  // Прежнее имя --prepare-suite сохранено для run-all: теперь шаг только проверяет готовый ELF.
  if (args.length > 1 || args.length === 1 && args[0] !== '--prepare-suite') {
    throw new Error('Использование: deepseekBinary.mts [--prepare-suite]');
  }

  process.stdout.write(`${JSON.stringify(await ensureTestDeepSeekBinary())}\n`);
}
