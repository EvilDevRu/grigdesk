import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { testWithDeepSeekBinary } from '../helpers/deepseekIntegration.mts';

import { runPackageTests } from '../../shared/node/packageTests.ts';

const repository = path.resolve(import.meta.dirname, '../..');

/**
 * Проверка shell-проводки дополняет поведенческую проверку runner ниже.
 * По явно переданному ELF run-all готовит общий кэш для интеграционных сценариев.
 * Сборка и скачивание внешнего исполнителя остаются вне общего прогона.
 */
test('run-all готовит ELF только при явном пути и сохраняет отдельные unit и SEA ступени', async () => {
  const source = await fs.readFile(path.join(repository, 'tests/run-all.sh'), 'utf8');

  assert.match(source, /if \[\[ -n "\$\{GRIGDESK_TEST_DEEPSEEK_BINARY:-\}" \]\]; then/u);
  assert.doesNotMatch(source, /fetchDeepSeekRelease/u);
  assert.match(source, /deepseekBinary\.mts" --prepare-suite/u);
  assert.match(source, /node "\$PROJECT_ROOT\/tests\/deepseek\/run\.mts" \|\| RC=1/u);
  assert.match(source, /node "\$PROJECT_ROOT\/tests\/deepseek\/run\.mts" --sea \|\| RC=1/u);
  assert.doesNotMatch(source, /npm --prefix "\$PROJECT_ROOT\/deepseek" (?:run )?test/u);
  assert.doesNotMatch(source, /GRIGDESK_TEST_DEEPSEEK_PAYLOAD/u);
  assert.match(source, /GRIGDESK_RELEASE_PUBLISH_CONTRACT=2/u);
});

/**
 * Stub только фиксирует argv вместо исполнения вложенного набора; внешний тест под guard.
 * Произвольные имена SEA файлов и код отказа runner наблюдаются через настоящий subprocess.
 */
test('общий runner выбирает все имена SEA без фильтра «настоящ» и возвращает отказ ступени', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'suite-wiring-'));
  const unit = path.join(root, 'unit');
  const sea = path.join(root, 'sea');
  const runner = path.join(root, 'runner.sh');
  const report = path.join(root, 'args.txt');
  const before = process.env.SUITE_WIRING_REPORT;

  t.after(async () => {
    if (before === undefined) {
      delete process.env.SUITE_WIRING_REPORT;
    } else {
      process.env.SUITE_WIRING_REPORT = before;
    }

    await fs.rm(root, { recursive: true, force: true });
  });
  await fs.mkdir(unit);
  await fs.mkdir(sea);
  await fs.writeFile(path.join(unit, 'unit.test.mts'), '');
  await fs.writeFile(path.join(sea, 'arbitrary-new-name.test.mts'), '');
  await fs.writeFile(path.join(sea, 'another.test.mts'), '');
  await fs.writeFile(path.join(sea, 'ignored.txt'), '');
  await fs.writeFile(runner, 'printf "%s\\n" "$@" > "$SUITE_WIRING_REPORT"\nexit 7\n');
  process.env.SUITE_WIRING_REPORT = report;

  const code = await runPackageTests({
    root,
    runner,
    directory: sea,
    sea: true
  });
  const argumentsList = (await fs.readFile(report, 'utf8')).trim().split('\n');

  assert.equal(code, 7, 'Отказ новой ступени нельзя поглотить');
  assert.deepEqual(argumentsList, [
    '--test',
    '--test-concurrency=1',
    path.join(sea, 'another.test.mts'),
    path.join(sea, 'arbitrary-new-name.test.mts'),
  ]);
  assert.equal(await runPackageTests({
    root,
    runner,
    directory: unit,
    sea: false
  }), 7);
  assert.deepEqual((await fs.readFile(report, 'utf8')).trim().split('\n'), [
    '--test',
    '--test-concurrency=2',
    path.join(unit, 'unit.test.mts'),
  ]);
});

/**
 * Настоящий ELF одинаково отвечает из корня и server; отсутствующий override не подменяется
 * и приводит к команде установки. Сборка из исходников здесь не проверяется: она живёт в dsh.
 */
testWithDeepSeekBinary('реальные CLI: root/server эквивалентны, missing binary не имеет fallback', {
  timeout: 900000,
}, async (t) => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const { ensureTestDeepSeekBinary } = await import('../helpers/deepseekBinary.mts');
  const execute = promisify(execFile);
  const candidate = await ensureTestDeepSeekBinary();
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'suite-cli-'));

  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const replies = await Promise.all([repository, path.join(repository, 'server')].map(async (cwd) => {
    const result = await execute(candidate.binary, ['--runtime-info', '--json'], {
      cwd,
      env: { PATH: '' },
    });

    assert.equal(result.stderr, '');

    return JSON.parse(result.stdout);
  }));

  assert.deepEqual(replies[0], replies[1]);
  assert.equal(replies[0].packageId, candidate.info.packageId);
  await assert.rejects(execute(process.execPath, [
    path.join(repository, 'server/scripts/prepareDeepSeekRuntime.mts'),
  ], {
    cwd: path.join(repository, 'server'),
    env: {
      PATH: process.env.PATH,
      HOME: root,
      GRIGDESK_HOME: root,
      GRIGDESK_DEEPSEEK_BIN: path.join(root, 'missing-binary'),
    },
  }), (error: unknown) => {
    const failed = error as { code: number; stderr: string };

    assert.equal(failed.code, 1);
    assert.match(failed.stderr, /deepseek:install/u);

    return true;
  });
});

/**
 * Реальный run-all стартует в чистой копии со зондами вместо дорогих наборов.
 * Без внешнего файла запускаются те же основные ступени, а preflight нужен только с явным путём.
 */
test('run-all проходит обычные ступени без ELF и готовит явно переданный файл один раз', async (t) => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const execute = promisify(execFile);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'suite-clean-'));
  const report = path.join(root, 'observed.jsonl');
  const prepares = path.join(root, 'prepared.txt');
  const cacheDir = path.join(root, 'external-cache');
  const binary = path.join(root, 'explicit-executor');

  t.after(() => fs.rm(root, { recursive: true, force: true }));

  for (const relative of ['shared', 'tests/deepseek']) {
    await fs.cp(path.join(repository, relative), path.join(root, relative), { recursive: true });
  }

  await fs.mkdir(path.join(root, 'bin'));
  await fs.mkdir(path.join(root, 'tests/engine'), { recursive: true });
  await fs.copyFile(path.join(repository, 'tests/run-all.sh'), path.join(root, 'tests/run-all.sh'));

  const observeSuite = 'exec "$SUITE_NODE" "$SUITE_PROBE"\n';

  await fs.writeFile(path.join(root, 'tests/layout.sh'), observeSuite);
  await fs.writeFile(path.join(root, 'tests/engine/run-offline.sh'), observeSuite);
  await fs.writeFile(path.join(root, 'tests/run-node-tests-safe.sh'), [
    '#!/bin/bash',
    'case "$1" in',
    '  */deepseekBinary.mts)',
    '    printf "%s\\n" "$*" >> "$SUITE_PREPARES"',
    '    printf "%s\\n" "$SUITE_METADATA" ;;',
    '  *) exec "$SUITE_NODE" "$SUITE_PROBE" ;;',
    'esac',
  ].join('\n'));

  const probe = path.join(root, 'probe.mjs');

  await fs.writeFile(probe, [
    'import fs from "node:fs/promises";',
    'await fs.appendFile(process.env.SUITE_REPORT, JSON.stringify({',
    '  binary: process.env.GRIGDESK_TEST_DEEPSEEK_BINARY ?? null,',
    '  cache: process.env.GRIGDESK_TEST_DEEPSEEK_CACHE_DIR ?? null,',
    '}) + "\\n");',
  ].join('\n'));
  await fs.writeFile(path.join(root, 'bin/npm'), '#!/bin/sh\n' + observeSuite, { mode: 0o755 });
  await fs.writeFile(path.join(root, 'bin/go'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  await fs.writeFile(path.join(root, 'tests/run-go-utilities.sh'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${path.join(root, 'bin')}:${process.env.PATH}`,
    GRIGDESK_TEST_DEEPSEEK_ROOT: path.join(root, 'artifacts'),
    GRIGDESK_RUN_ALL_LOCK: path.join(root, 'run-all.lock'),
    SUITE_NODE: process.execPath,
    SUITE_PROBE: probe,
    SUITE_REPORT: report,
    SUITE_PREPARES: prepares,
    SUITE_METADATA: JSON.stringify({ cacheDir }),
  };

  delete env.NODE_TEST_CONTEXT;
  delete env.GRIGDESK_TEST_DEEPSEEK_BINARY;
  delete env.GRIGDESK_TEST_DEEPSEEK_CACHE_DIR;

  const script = path.join(root, 'tests/run-all.sh');

  await execute('bash', [script], { cwd: root, env, timeout: 20000 });

  const ordinary = (await fs.readFile(report, 'utf8')).trim().split('\n');

  assert.ok(ordinary.length >= 10, 'Основные ступени запустились без ELF');
  assert.ok(ordinary.every((line) => line === JSON.stringify({ binary: null, cache: null })));
  await assert.rejects(fs.access(prepares), { code: 'ENOENT' });
  await fs.writeFile(report, '');
  await execute('bash', [script], {
    cwd: root,
    env: { ...env, GRIGDESK_TEST_DEEPSEEK_BINARY: binary },
    timeout: 20000,
  });

  const explicit = (await fs.readFile(report, 'utf8')).trim().split('\n');
  const preparations = (await fs.readFile(prepares, 'utf8')).trim().split('\n');

  assert.equal(explicit.length, ordinary.length);
  assert.ok(explicit.every((line) => line === JSON.stringify({ binary, cache: cacheDir })));
  assert.equal(preparations.length, 1);
  assert.ok(preparations[0]!.endsWith('--prepare-suite'));
});
