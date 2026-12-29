import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import ts from '../../../server/node_modules/typescript/lib/typescript.js';

export const sourceRoot = path.resolve(import.meta.dirname, '../../..');
const execute = promisify(execFile);
const identity = createHash('sha256').update(sourceRoot).digest('hex').slice(0, 12);
const cacheRoot = path.join(os.tmpdir(), `grigdesk-types-${identity}-${process.ppid}`);
const packageDirectory = path.join(cacheRoot, 'package');
const heapOption = '--max-old-space-size=3072';

/**
 * Все тяжёлые дочерние процессы проверок делят одну очередь и снимок пакета.
 * Каталог привязан к родительскому node:test, поэтому следующий прогон не берёт старую сборку.
 */
export async function compilerLease(action) {
  await mkdir(cacheRoot, { recursive: true });

  const lock = path.join(cacheRoot, 'compiler.lock');
  const deadline = Date.now() + 300_000;

  while (true) {
    try {
      await mkdir(lock);
      break;
    } catch (error) {
      if (error.code !== 'EEXIST' || Date.now() > deadline) {
        throw error;
      }

      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  try {
    return await action();
  } finally {
    await rm(lock, { recursive: true, force: true });
  }
}

/**
 * Ограничение кучи дочернего компилятора явно перекрывает 1024 МБ сторожа.
 * OOM всегда ошибка окружения проверки и никогда не подтверждение отрицательного типа.
 */
async function executeCommand(executable, args, cwd) {
  let result;

  try {
    const output = await execute(executable, args, {
      cwd,
      env: { ...process.env, NODE_OPTIONS: heapOption },
      timeout: 240_000,
      maxBuffer: 16 * 1024 * 1024,
    });

    result = { code: 0, output: output.stdout + output.stderr };
  } catch (error) {
    assert.equal(typeof error.code, 'number', `Процесс не запущен: ${error.message}`);
    result = { code: error.code, output: String(error.stdout) + String(error.stderr) };
  }

  assert.doesNotMatch(result.output, /heap out of memory|allocation failed|FATAL ERROR/i);

  return result;
}

/**
 * Отдельная очередь удерживает только один компилятор за раз.
 * Сам запуск общий со сборкой пакета, чтобы повторно не брать тот же lock.
 */
export async function command(executable, args, cwd) {
  return compilerLease(() => executeCommand(executable, args, cwd));
}

/**
 * Новый пакет собирается репозиторной командой из чужого cwd с явным out-dir.
 * Проверки используют готовую папку, не удваивая тяжёлый emit.
 */
export async function builtPackage() {
  return compilerLease(async () => {
    const ready = path.join(cacheRoot, 'ready');
    const exists = await access(ready).then(() => true, () => false);

    if (!exists) {
      const result = await executeCommand('npm', [
        '--prefix', path.join(sourceRoot, 'server'), 'run', 'build:plugin-types',
        '--', '--out-dir', packageDirectory,
      ], cacheRoot);

      assert.equal(result.code, 0,
        `TSDK-PACKAGE: команда сборки пакета отсутствует или не работает:\n${result.output}`);
      await writeFile(ready, 'ready');
    }

    return packageDirectory;
  });
}

/**
 * Каждый consumer независим от исходников ядра и от других отрицательных примеров.
 * Разрешены только готовый SDK и установленные peer/tool зависимости, без сетевой установки.
 */
export async function consumer(t, { example = false } = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'grigdesk-types-consumer-'));

  t.after(() => rm(directory, { recursive: true, force: true }));

  if (example) {
    const exampleRoot = path.join(sourceRoot, 'packages/plugin-types/example');
    const exists = await access(path.join(exampleRoot, 'package.json')).then(() => true, () => false);

    assert.ok(exists, 'TSDK-EXAMPLE: отсутствует версионируемый пример TypeScript');
    await cp(exampleRoot, directory, { recursive: true });
  } else {
    await writeFile(path.join(directory, 'package.json'), JSON.stringify({ type: 'module', private: true }));
  }

  const sdk = await builtPackage();
  const modules = path.join(directory, 'node_modules');

  await mkdir(path.join(modules, '@grigdesk'), { recursive: true });
  await cp(sdk, path.join(modules, '@grigdesk/plugin-types'), { recursive: true });

  for (const name of ['fastify', '@types/node', 'typescript', 'esbuild']) {
    const target = path.join(modules, name);

    await mkdir(path.dirname(target), { recursive: true });
    await symlink(path.join(sourceRoot, 'server', 'node_modules', name), target, 'dir');
  }

  await mkdir(path.join(modules, '.bin'), { recursive: true });

  await symlink(path.join(modules, 'typescript/bin/tsc'), path.join(modules, '.bin/tsc'));

  return directory;
}

/**
 * Настройки внешнего проекта преднамеренно строже внутренних emit-конфигураций.
 * Исходников ядра и дополнительных путей разрешения модулей здесь нет.
 */
export async function compileConsumer(directory, source) {
  const filename = 'consumer.mts';

  await writeFile(path.join(directory, filename), source);
  await writeFile(path.join(directory, 'tsconfig.json'), JSON.stringify({
    compilerOptions: {
      strict: true,
      noEmit: true,
      skipLibCheck: false,
      target: 'ES2023',
      module: 'NodeNext',
      moduleResolution: 'NodeNext',
      resolveJsonModule: true,
      types: ['node'],
    },
    include: [filename],
  }, null, 2));

  const compiler = 'typescript/bin/tsc';

  return command(process.execPath, [
    path.join(sourceRoot, 'server/node_modules', compiler), '-p', 'tsconfig.json', '--pretty', 'false',
  ], directory);
}

/**
 * Проверка исходного контракта включает декораторы приложения.
 * Этот проект отделён от проверки потребителя готового пакета.
 */
export async function compileSourceContract(t, filename) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'grigdesk-types-source-'));
  const config = path.join(directory, 'tsconfig.json');
  const nodeTypes = path.join(sourceRoot, 'server/node_modules/@types/node');
  const types = [nodeTypes];
  const compiler = 'typescript/bin/tsc';

  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(config, JSON.stringify({
    extends: path.join(sourceRoot, 'server', 'tsconfig.json'),
    compilerOptions: { types },
    include: [
      path.join(sourceRoot, 'tests/types', filename),
      path.join(sourceRoot, 'server/src/lib/fastifyDecorations.ts'),
    ],
    exclude: [],
  }));

  return command(process.execPath, [
    path.join(sourceRoot, 'server/node_modules', compiler), '-p', config, '--pretty', 'false',
  ], sourceRoot);
}

/**
 * Отрицательный пример обязан сломаться на нужной операции в нужном файле.
 * Ошибки импорта, сервиса или исчерпания памяти не принимаются за RED типов.
 */
export function expectTypeFailure(result, filename, code) {
  assert.notEqual(result.code, 0, 'Преднамеренная ошибка типов осталась незамеченной');
  assert.match(result.output, new RegExp(`${filename.replaceAll('.', '\\.')}[^\\n]*${code}`));
  assert.doesNotMatch(result.output, /TS2307|TS2688|Cannot find module|heap out of memory/i);
}

/**
 * Список файлов нужен для проверки переносимости и состава готового payload.
 * Обход ограничен созданной тестом папкой, ссылки на исходное дерево не разыменовываются.
 */
export async function filesUnder(directory) {
  const result = [];

  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const name = path.join(directory, entry.name);

    if (entry.isDirectory()) {
      result.push(...await filesUnder(name));
    } else {
      assert.equal(entry.isSymbolicLink(), false, `Ссылка в переносимом пакете: ${name}`);
      result.push(name);
    }
  }

  return result;
}

export { ts };
