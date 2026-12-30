import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { isolatedFetch } from '../../server/src/lib/isolatedFetch.ts';
import { spawnDeepSeekBinary } from '../../server/src/lib/deepseek/binaryProcess.ts';
import { buildDeepSeekChildEnv } from '../../server/src/lib/deepseek/env.ts';
import { configureWindowsProcessIdentity } from '../../shared/node/windowsProcessIdentity.ts';
import { captureUserCliParent } from '../../shared/node/userCliParentEnvironment.ts';
import { assertNoExternalCliProcess } from '../../server/src/lib/providerInstall/externalProcesses.ts';
import { resolveUserCliNpm } from '../../server/src/lib/providerInstall/userCliEnvironment.ts';
import { resolveExternalRuntime } from '../../server/src/lib/providerInstall/npmEnvironment.ts';
import { ProviderInstallService } from '../../server/src/lib/providerInstall/service.ts';
import type { ExecutorAdapter } from '../../server/src/lib/executors/index.ts';
import { runCommand, type PluginCommandResult } from '../../server/src/lib/packageInstall/runCommand.ts';
import { registerProviderInstallations } from '../../server/src/modules/providers/installations.ts';

const require = createRequire(new URL('../../server/package.json', import.meta.url));
const Fastify = require('fastify') as typeof import('fastify').fastify;
const inputRoot = process.env.GRIGDESK_WINDOWS_PROVIDER_TEST;
const windows = process.platform === 'win32' && inputRoot;
const fakeVersion = '1.23.4';

test('Windows завершает Harness через EOF и ждёт освобождения Job', { skip: !windows }, async () => {
  configureWindowsProcessIdentity(path.join(inputRoot!, 'factory.exe'));

  const env = buildDeepSeekChildEnv({
    source: {
      SystemRoot: process.env.SystemRoot,
      TEMP: inputRoot,
      DEEPSEEK_API_KEY: 'synthetic',
      NODE_OPTIONS: '--trace-warnings',
      UNRELATED: 'other',
    },
    dshHome: inputRoot!,
  });

  assert.equal(env.TEMP, inputRoot);
  assert.equal(env.SystemRoot, process.env.SystemRoot);
  assert.equal(env.NODE_OPTIONS, undefined);
  assert.equal(env.UNRELATED, undefined);

  const program = `
    process.stdin.resume();
    process.stdin.on("end", () => {
      process.stdout.write("disposed");
    });
    process.stdout.write("ready");
  `;
  const owner = spawnDeepSeekBinary(process.execPath, ['-e', program], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';

  owner.child.stdout!.on('data', (data) => {
    output += data.toString();
  });

  try {
    await once(owner.child.stdout!, 'data', { signal: AbortSignal.timeout(10000) });
    assert.equal(output, 'ready');
  } finally {
    await owner.stop();
  }

  assert.equal(output, 'readydisposed');
  assert.deepEqual(await owner.closed, { code: 0, signal: null });
  await owner.stop();
});

test('код 78 фабрики не подтверждает освобождение Windows Job', { skip: !windows }, async () => {
  configureWindowsProcessIdentity(path.join(inputRoot!, 'factory.exe'));

  const owner = spawnDeepSeekBinary(process.execPath, ['-e', 'process.exit(78)'], {});

  assert.equal((await owner.closed).code, 78);
  await assert.rejects(owner.stop(), {
    code: 'deepseek_binary_cleanup',
    stopDetails: {
      groupGone: false,
      escalated: false,
      failedSpawn: false,
      exit: { code: 78, signal: null },
    },
  });
});

const result = (stdout = '', code = 0): PluginCommandResult => ({
  stdout,
  code,
  stderr: '',
  signal: null,
  timedOut: false,
  aborted: false,
  stdoutTruncated: false,
  stderrTruncated: false,
  workspaceLimitExceeded: false,
});

/**
 * Стенд использует Windows Node/npm из закреплённого архива и настоящую
 * фабрику. Только скачивание пакета и авария SQLite подменены фикстурой.
 */
async function setup(t: TestContext, id: string) {
  const home = await fs.mkdtemp(path.join(inputRoot!, 'provider fixture '));
  const runtimeRoot = path.join(inputRoot!, 'backend');
  const dataHome = path.join(home, 'data');
  const prefix = path.join(home, 'custom prefix');
  const binName = id === 'minimax' ? 'mcode' : 'kimi';
  const packageId = id === 'minimax' ? '@minimax-ai/code' : '@moonshot-ai/kimi-code';
  const env = {
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(home, 'Roaming'),
    Path: path.join(home, 'empty PATH'),
    SYSTEMROOT: process.env.SYSTEMROOT,
    TEMP: home,
    TMP: home,
  };
  const roots = {
    dataHome,
    runtimeRoot,
    installationRoot: runtimeRoot,
  };
  const state = {
    mutations: 0,
    sqliteFailed: false,
    unknownHook: false,
  };

  const factory = path.join(inputRoot!, 'factory.exe');

  configureWindowsProcessIdentity(factory);
  process.env.GRIGDESK_FACTORY_BIN = factory;
  await fs.writeFile(path.join(home, '.npmrc'), `prefix=${prefix}\n`);

  const adapter: ExecutorAdapter = {
    id,
    name: id,
    bin: () => binName,
    probe: () => ({ ok: false, version: null }),
    auth: () => ({
      mode: 'none',
      available: false,
      label: 'Фикстура',
    }),
    externalCli: () => ({
      binName,
      packageId,
      configKey: 'fixtureBin',
      envKey: 'FIXTURE_BIN',
      verifySqlite: id === 'minimax',
    }),
  };
  const service = new ProviderInstallService({
    config: {},
    statePath: path.join(dataHome, 'state.json'),
    artifactsDir: path.join(home, 'artifacts'),
    env,
    roots,
    adaptersOf: async () => new Map([[id, adapter]]),
    latestOf: () => fakeVersion,
    refreshModels: async () => {},
    invalidate: async () => {},
    broadcast: () => {},
    /**
     * Фикстура имитирует файловый эффект npm. Версию установленного
     * физического entry запускает настоящий Windows Node через Job Object.
     */
    async runCommand(file, args, options) {
      if (args.includes('--eval')) {
        return result('', state.sqliteFailed ? 1 : 0);
      }

      const npm = args.findIndex((argument) => argument.endsWith('npm-cli.js'));

      if (npm < 0) {
        return runCommand(file, args, options);
      }
      if (args[npm + 1] === 'view') {
        return result(JSON.stringify('sha512-Zml4dHVyZQ=='));
      }

      const target = args[args.indexOf('--prefix') + 1]!;
      const root = path.join(target, 'node_modules', packageId);

      if (target === prefix) {
        state.mutations += 1;
      }

      await fs.mkdir(root, { recursive: true });
      await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({
        name: packageId,
        version: fakeVersion,
        bin: { [binName]: 'entry.mjs' },
        ...(state.unknownHook ? { scripts: { postinstall: 'node unknown.js' } } : {}),
      }));
      await fs.writeFile(path.join(root, 'entry.mjs'), `console.log('${fakeVersion}');\n`);

      return result();
    },
  });
  const app = Fastify();

  registerProviderInstallations(app, service);
  t.after(async () => {
    await app.close();
    await service.dispose();
    await fs.rm(home, { recursive: true, force: true });
  });

  return {
    service,
    app,
    roots,
    env,
    home,
    prefix,
    state,
    binName,
    endpoint: `/api/providers/installations/v2/${id}/install`,
  };
}

/**
 * Poll читает тот же lifecycle snapshot, что окно Qt после старта.
 * Таймер позволяет проверить завершение без задержек долгого общего теста.
 */
async function completed(service: ProviderInstallService, id: string) {
  const deadline = Date.now() + 10_000;

  while (Date.now() < deadline) {
    const snapshot = await service.currentLifecycle();

    if (!snapshot.active && snapshot.recent[id]) {
      return snapshot.recent[id];
    }

    await sleep(50);
  }

  assert.fail('Операция в фикстуре Windows не завершилась');
}

for (const id of ['kimi', 'minimax']) {
  test(`Windows ${id}: prepare без Bash, подтверждение и проверка версии`, { skip: !windows }, async (t) => {
    const stand = await setup(t, id);
    const preview = await stand.app.inject({
      method: 'POST',
      url: stand.endpoint + '/prepare',
      payload: {},
    });

    assert.equal(preview.statusCode, 200, preview.body);

    const { token, targetVersion, prefix, warnings } = preview.json();

    assert.equal(targetVersion, fakeVersion);
    assert.equal(path.basename(prefix), 'custom prefix');
    assert.match(prefix, /provider fixture [^\\]+\\custom prefix$/u);
    assert.ok(warnings.some((warning: { code: string }) => warning.code === 'bundled_provider_node'));
    assert.equal(stand.state.mutations, 0);

    const request = {
      method: 'POST' as const,
      url: stand.endpoint + '/start',
      payload: { preparationToken: token },
    };

    if (id === 'minimax') {
      stand.state.sqliteFailed = true;
    }

    const start = await stand.app.inject(request);

    assert.equal(start.statusCode, 202, start.body);
    assert.equal((await stand.app.inject(request)).statusCode, 409);

    const job = await completed(stand.service, id);

    if (id === 'minimax') {
      assert.equal(job?.status, 'failed');
      assert.equal(job.error?.code, 'sqlite_unverified');
      stand.state.sqliteFailed = false;

      const retry = await stand.app.inject({
        method: 'POST',
        url: stand.endpoint + '/prepare',
        payload: {},
      });

      assert.equal(retry.statusCode, 200, retry.body);
      request.payload.preparationToken = retry.json().token;
      assert.equal((await stand.app.inject(request)).statusCode, 202);
      assert.equal((await completed(stand.service, id))?.after, fakeVersion);
    } else {
      assert.equal(job?.status, 'succeeded');
      assert.equal(job.after, fakeVersion);
    }
  });
}

test('Отказ Windows до старта: отсутствие npm, конфликт и незнакомый hook', { skip: !windows }, async (t) => {
  const stand = await setup(t, 'kimi');

  assert.equal(JSON.parse(captureUserCliParent({ Path: stand.prefix })).path, stand.prefix);
  await assert.rejects(resolveExternalRuntime({
    ...stand,
    roots: { ...stand.roots, runtimeRoot: stand.home },
  }), { code: 'npm_missing' });

  await fs.mkdir(stand.prefix);
  await fs.writeFile(path.join(stand.prefix, stand.binName + '.cmd'), '@echo custom');

  const request = {
    method: 'POST' as const,
    url: stand.endpoint + '/prepare',
    payload: {},
  };
  const effective = await resolveUserCliNpm({
    ...stand,
    cliName: stand.binName,
    packageId: '@moonshot-ai/kimi-code',
    scratch: stand.home,
  });

  assert.equal(effective.prefix, stand.prefix);

  const conflict = await stand.app.inject(request);

  assert.equal(conflict.statusCode, 409,
    `Действие ${conflict.json().method}, prefix ${path.basename(conflict.json().prefix || '')}`);
  assert.equal(conflict.json().error, 'installation_conflict');
  await fs.rm(path.join(stand.prefix, stand.binName + '.cmd'));
  stand.state.unknownHook = true;

  const unreviewed = await stand.app.inject(request);

  assert.equal(unreviewed.statusCode, 409);
  assert.equal(unreviewed.json().error, 'installer_strategy_unverified');
  assert.equal(stand.state.mutations, 0);
  await assertNoExternalCliProcess(stand.prefix, []);
});

test('Windows не заменяет копию, которую держит внешний Node', { skip: !windows }, async (t) => {
  const stand = await setup(t, 'kimi');
  const program = path.join(stand.prefix, 'holding.mjs');

  await fs.mkdir(stand.prefix);
  await fs.writeFile(program, 'setTimeout(() => {}, 30_000);\n');

  const child = spawn(process.execPath, [program], {
    stdio: 'ignore',
    windowsHide: true,
  });
  const exited = once(child, 'close');

  try {
    await once(child, 'spawn');
    await assert.rejects(assertNoExternalCliProcess(stand.prefix, [program]), { code: 'provider_in_use' });
  } finally {
    child.kill();
    await exited;
  }
});

test('Сетевой процесс отдаёт проверенный ответ в Windows', { skip: !windows }, async (t) => {
  const app = Fastify();

  t.after(() => app.close());
  app.get('/', async () => ({ ok: true }));

  const origin = await app.listen({ host: '127.0.0.1', port: 0 });
  const result = await isolatedFetch(origin);

  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { ok: true });
});
