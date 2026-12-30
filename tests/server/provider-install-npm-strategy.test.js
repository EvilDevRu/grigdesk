import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { sha256 } from '../../shared/node/hash.ts';
import { artifactsPath } from '../../shared/runtime/dataHome.ts';
import reviewed from '../../server/src/lib/providerInstall/npmReviewedHooks.json' with { type: 'json' };

import {
  npmViewString, prepareNpmStrategy, revalidateNpmStrategy, executeNpmStrategy,
} from '../../server/src/lib/providerInstall/npmStrategy.ts';

const base = path.join(artifactsPath({ env: process.env, home: os.homedir() }),
  'external-cli-lifecycle/npm-fixtures');
const result = (stdout = '') => ({
  code: 0,
  signal: null,
  timedOut: false,
  aborted: false,
  stdout,
  stderr: '',
  stdoutTruncated: false,
  stderrTruncated: false,
  workspaceLimitExceeded: false,
});

/**
 * Поддельный transport меняет только изолированный prefix штатной формы npm.
 * Поведение repair проверяет файлы зависимости, а не последовательность внутренних вызовов.
 */
async function fixture(t, operation = 'reinstall', options = {}) {
  await fs.mkdir(base, { recursive: true });

  const directory = await fs.mkdtemp(path.join(base, 'case-'));
  const prefix = path.join(directory, 'user');
  const root = path.join(prefix, 'lib/node_modules/@fixture/cli');
  const alias = path.join(prefix, 'bin/fixture');
  const node = path.join(directory, 'node');
  const npm = path.join(directory, 'npm');
  const version = options.version ?? '1.2.3';

  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  await fs.writeFile(node, 'node');
  await fs.writeFile(npm, 'npm');

  /**
   * Materialize кладёт только fixture-пакет в изолированный prefix.
   * Никаких пользовательских файлов за пределами temporary directory.
   */
  async function install(target) {
    const targetRoot = path.join(target, 'lib/node_modules/@fixture/cli');

    await fs.mkdir(targetRoot, { recursive: true });
    await fs.writeFile(path.join(targetRoot, 'package.json'), JSON.stringify({
      name: '@fixture/cli',
      version,
      bin: { fixture: 'cli.js' },
      scripts: options.profile?.lifecycle,
    }));
    await fs.writeFile(path.join(targetRoot, 'cli.js'), 'ok');
    await fs.writeFile(path.join(targetRoot, 'dependency.js'), 'intact');

    for (const [file, bytes] of Object.entries(options.files ?? {})) {
      await fs.mkdir(path.dirname(path.join(targetRoot, file)), { recursive: true });
      await fs.writeFile(path.join(targetRoot, file), bytes);
    }

    await fs.mkdir(path.join(target, 'bin'), { recursive: true });
    await fs.symlink('../lib/node_modules/@fixture/cli/cli.js', path.join(target, 'bin/fixture'))
      .catch((error) => {
        if (error.code !== 'EEXIST') {
          throw error;
        }
      });
  }

  await install(prefix);

  const calls = [];
  const input = {
    providerId: 'fixture',
    operation,
    definition: {
      packageId: '@fixture/cli',
      binName: 'fixture',
      configKey: 'fixtureBin',
      envKey: 'FIXTURE_BIN',
    },
    selected: {
      source: 'npm',
      root,
      prefix,
      version,
      path: alias,
      aliases: [alias],
      resourceKey: 'a'.repeat(64),
      installationId: 'b'.repeat(64),
      state: 'ready',
    },
    runtime: {
      node,
      npm,
      home: directory,
      env: { HOME: directory, PATH: path.join(prefix, 'bin') },
    },
    prefix,
    version,
    scratch: path.join(directory, 'scratch'),
    /**
     * Транспорт имитирует только файловые эффекты npm в изолированной папке.
     * Различие install/uninstall проверяется по состоянию prefix, не по argv.
     */
    async run(file, args) {
      calls.push([file, ...args]);

      if (file === alias) {
        return result(`fixture ${version}`);
      }
      if (args[1] === 'view') {
        return result(JSON.stringify(options.integrity ?? 'sha512-Zml4dHVyZQ=='));
      }

      const target = args[args.indexOf('--prefix') + 1];

      if (args[1] === 'uninstall') {
        await fs.rm(root, { recursive: true });
        await fs.unlink(alias);
      } else {
        if (target === prefix) {
          assert.equal(await fs.stat(path.join(root, 'corrupt-only')).then(() => true, () => false), false);
        }

        await install(target);
      }

      return result();
    },
  };

  if (operation === 'install') {
    await fs.rm(root, { recursive: true });
    await fs.unlink(alias);
    input.selected = null;
  }

  return {
    input,
    root,
    alias,
    directory,
    calls,
  };
}

/**
 * Искусственный проверенный hook отделяет допуск байтов от integrity всего tarball.
 * Новые версии получают другой registry integrity, сохраняя те же команды и файлы.
 */
async function reviewedFixture(t, version = '1.2.4', integrity = 'sha512-bmV3LXZlcnNpb24=') {
  const files = { 'scripts/postinstall.cjs': '// проверенный hook\n' };
  const profile = {
    name: '@fixture/cli',
    reviewedVersion: '1.2.3',
    integrity: 'sha512-cmV2aWV3ZWQ=',
    lifecycle: { postinstall: 'node scripts/postinstall.cjs' },
    files: Object.fromEntries(Object.entries(files).map(([file, bytes]) => [file, sha256(bytes)])),
  };

  reviewed.push(profile);
  t.after(() => reviewed.splice(reviewed.indexOf(profile), 1));

  return fixture(t, 'install', {
    version,
    integrity,
    profile,
    files,
  });
}

test('npm view читает одну версию в форматах npm 11 и 12', () => {
  assert.equal(npmViewString('"0.9.2"'), '0.9.2');
  assert.equal(npmViewString('["0.9.2"]'), '0.9.2');
  assert.equal(npmViewString('["0.8.8", "0.9.2"]'), null);
  assert.equal(npmViewString('invalid'), null);
});

test('npm 12 возвращает единственное значение integrity в массиве', async (t) => {
  const integrity = 'sha512-Ynl0ZXM=';
  const { input } = await reviewedFixture(t, '1.2.4', [integrity]);
  const run = input.run;
  const approvals = [];

  input.run = async (file, args, options) => {
    if (args.includes('install')) {
      approvals.push(options.env.npm_config_allow_scripts);
    }

    return run(file, args, options);
  };

  const prepared = await prepareNpmStrategy(input);

  assert.equal(prepared.graph[0].integrity, integrity);
  await executeNpmStrategy(prepared, { async phase() {} });
  assert.deepEqual(approvals, [undefined, undefined, '@fixture/cli']);
  assert.equal(input.runtime.env.npm_config_allow_scripts, undefined);
});

test('npm отвергает неоднозначную или вложенную выдачу и сверяет прежний integrity', async (t) => {
  const hash = 'sha512-Ynl0ZXM=';

  for (const integrity of [[], [hash, hash], [[hash]], [null]]) {
    const { input } = await fixture(t, 'install', { integrity });

    await assert.rejects(prepareNpmStrategy(input), { code: 'npm_graph_invalid' });
  }

  const { input } = await reviewedFixture(t, '1.2.3', [hash]);

  await assert.rejects(prepareNpmStrategy(input), { code: 'installer_strategy_unverified' });
});

/**
 * Первичная и повторная распаковка дают одинаковый граф. На вход проверки
 * должны попасть обе версии зависимости и повторные копии по разным путям.
 */
async function graphFixture(t, respond) {
  const files = {};

  for (const [location, version] of [
    ['dep', '1.0.0'],
    ['other', '1.0.0'],
    ['other/node_modules/dep', '2.0.0'],
    ['third', '1.0.0'],
    ['third/node_modules/dep', '1.0.0'],
  ]) {
    files[`node_modules/${location}/package.json`] = JSON.stringify({
      name: path.basename(location),
      version,
    });
  }

  const stand = await fixture(t, 'install', { files });
  const run = stand.input.run;
  const batches = [];

  stand.input.run = async (file, args, options) => {
    if (args[0] === stand.input.runtime.npm) {
      return run(file, args, options);
    }

    assert.equal(file, stand.input.runtime.node);
    assert.equal(args[1], stand.input.runtime.npm);
    assert.equal(options.cwd, stand.directory);
    assert.equal(options.env, stand.input.runtime.env);
    assert.equal(options.signal, stand.input.signal);
    assert.equal(path.basename(args[2]), 'cache');
    batches.push(JSON.parse(await fs.readFile(args[3], 'utf8')));

    return respond();
  };

  return { ...stand, batches };
}

test('один процесс сверяет весь граф до повторной распаковки без запуска npm view на каждый узел',
  async (t) => {
    const hashes = ['YQ==', 'Yg==', 'Yw==', 'ZA==', 'ZQ==', 'Yg=='].map((value) => 'sha512-' + value);
    const stand = await graphFixture(t, () => result(JSON.stringify(hashes)));
    const { input, calls, batches } = stand;

    input.signal = new AbortController().signal;

    const prepared = await prepareNpmStrategy(input);

    assert.equal(batches.length, 1);
    assert.deepEqual(batches[0], prepared.graph.map(({ name, version }) => [name, version]));
    assert.deepEqual(prepared.graph.map((entry) => entry.integrity), hashes);
    assert.deepEqual(calls.map((args) => args[2]), ['install', 'install']);
    assert.ok(calls.every((args) => args.includes('--ignore-scripts')));
    assert.ok(calls[1].includes('--offline'));
  });

test('неполный или недостоверный ответ проверки запрещает подготовку без перехода на npm view',
  async (t) => {
    const valid = Array(6).fill('sha512-YQ==');

    for (const reply of [
      result('['),
      result(JSON.stringify(valid.slice(1))),
      result(JSON.stringify([...valid, 'sha512-YQ=='])),
      result(JSON.stringify(valid.with(2, null))),
      result(JSON.stringify(valid.with(3, ['sha512-YQ==']))),
      result(JSON.stringify(valid.with(4, 'sha1-YQ=='))),
      { ...result(JSON.stringify(valid)), code: 1 },
      { ...result(JSON.stringify(valid)), stdoutTruncated: true },
      {
        ...result(),
        code: 78,
        aborted: true,
      },
      {
        ...result(),
        code: 78,
        timedOut: true,
      },
    ]) {
      const { input, calls } = await graphFixture(t, () => reply);

      await assert.rejects(prepareNpmStrategy(input), {
        code: /^(npm_graph_invalid|npm_command_failed|npm_command_timeout)$/u,
      });
      assert.deepEqual(calls.map((args) => args[2]), ['install']);
    }
  });

test('нестандартная сборка npm без модулей проверки сохраняет прежнюю сверку из своего кэша',
  async (t) => {
    const { input, calls, batches } = await graphFixture(t, () => ({ ...result(), code: 78 }));
    const prepared = await prepareNpmStrategy(input);
    const queries = calls.filter((args) => args[2] === 'view');

    assert.equal(batches.length, 1);
    assert.equal(queries.length, prepared.graph.length);
    assert.ok(queries.every((args) => args.includes('--offline') && args.includes(prepared.cache)));
  });

test('проверка обязательной SQLite не даёт подтвердить сломанную установку по версии', async (t) => {
  const { input } = await fixture(t, 'install');
  const run = input.run;

  input.definition.verifySqlite = true;
  input.run = async (file, args, options) => {
    if (args.includes('--eval')) {
      return { ...result(), code: 1 };
    }

    return run(file, args, options);
  };

  const prepared = await prepareNpmStrategy(input);

  await assert.rejects(executeNpmStrategy(prepared, { async phase() {} }), {
    code: 'version_unverified',
  });
});

test('repair сохраняет версию, восстанавливает dependency и оставляет backup до postcheck', async (t) => {
  const { input, root, directory, calls } = await fixture(t);

  await fs.writeFile(path.join(root, 'dependency.js'), 'corrupt');
  await fs.writeFile(path.join(root, 'corrupt-only'), 'garbage');
  await fs.writeFile(path.join(directory, 'credentials'), 'canary');

  const prepared = await prepareNpmStrategy(input);

  await revalidateNpmStrategy(prepared);
  await executeNpmStrategy(prepared, { async phase() {} });
  assert.equal(await fs.readFile(path.join(root, 'dependency.js'), 'utf8'), 'intact');
  assert.equal(await fs.readFile(path.join(prepared.backup, 'dependency.js'), 'utf8'), 'corrupt');
  assert.equal(await fs.readFile(path.join(directory, 'credentials'), 'utf8'), 'canary');
  assert.equal(calls.some((call) => call.includes('--offline') && !call.includes('--ignore-scripts')), true);
});

test('изменение dependency после preview запрещает start до npm', async (t) => {
  const { input, root, calls } = await fixture(t);
  const prepared = await prepareNpmStrategy(input);
  const before = calls.length;

  await fs.writeFile(path.join(root, 'dependency.js'), 'changed-after-preview');
  await assert.rejects(revalidateNpmStrategy(prepared), { code: 'preparation_changed' });
  assert.equal(calls.length, before);
});

test('uninstall удаляет только выбранный пакет и оставляет canary HOME', async (t) => {
  const { input, root, directory } = await fixture(t, 'uninstall');

  await fs.writeFile(path.join(directory, 'auth'), 'canary');

  const prepared = await prepareNpmStrategy(input);

  await revalidateNpmStrategy(prepared);
  await executeNpmStrategy(prepared, { async phase() {} });
  assert.equal(await fs.stat(root).then(() => true, () => false), false);
  assert.equal(await fs.readFile(path.join(directory, 'auth'), 'utf8'), 'canary');
});

test('offline-прогон перед mutation замечает изменившийся dependency graph', async (t) => {
  const { input } = await fixture(t);
  const prepared = await prepareNpmStrategy(input);
  const original = input.run;

  input.run = async (file, args) => {
    const value = await original(file, args);
    const target = args[args.indexOf('--prefix') + 1] ?? '';
    const targetRoot = path.join(target, 'lib/node_modules/@fixture/cli');

    if (target.includes('rehearsal') && await fs.stat(targetRoot).then(() => true, () => false)) {
      await fs.mkdir(path.join(targetRoot, 'node_modules/@fixture/new'), { recursive: true });
      await fs.writeFile(path.join(targetRoot, 'node_modules/@fixture/new/package.json'),
        JSON.stringify({ name: '@fixture/new', version: '9.9.9' }));
    }

    return value;
  };

  await assert.rejects(revalidateNpmStrategy(prepared), { code: 'npm_graph_changed' });
});

test('новая версия с прежними хуками закрепляет свой integrity в preview и проходит start', async (t) => {
  const { input, root, calls } = await reviewedFixture(t);
  const prepared = await prepareNpmStrategy(input);

  assert.deepEqual(prepared.graph, [{
    relative: '',
    name: '@fixture/cli',
    version: '1.2.4',
    integrity: 'sha512-bmV3LXZlcnNpb24=',
  }]);
  assert.equal(await fs.lstat(root).then(() => true, () => false), false);
  await revalidateNpmStrategy(prepared);
  await executeNpmStrategy(prepared, {
    async phase() {},
  });
  assert.equal(JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8')).version, '1.2.4');
  assert.ok(calls.some((call) => call[2] === 'install'
    && call.includes('--offline') && !call.includes('--ignore-scripts')));
});

test('точная проверенная версия по-прежнему требует integrity своего tarball', async (t) => {
  const { input } = await reviewedFixture(t, '1.2.3');

  await assert.rejects(prepareNpmStrategy(input), { code: 'installer_strategy_unverified' });
});

test('точная версия с совпавшими хуками и integrity проходит подготовку', async (t) => {
  const { input } = await reviewedFixture(t, '1.2.3', 'sha512-cmV2aWV3ZWQ=');
  const prepared = await prepareNpmStrategy(input);

  assert.equal(prepared.graph[0].integrity, 'sha512-cmV2aWV3ZWQ=');
});

test('допуск по байтам не разрешает отсутствующий registry integrity', async (t) => {
  const { input } = await reviewedFixture(t, '1.2.4', '');

  await assert.rejects(prepareNpmStrategy(input), { code: 'npm_graph_invalid' });
});

test('новый hook-файл в offline-прогоне запрещает start после допуска по байтам', async (t) => {
  const { input, root, calls } = await reviewedFixture(t);
  const prepared = await prepareNpmStrategy(input);
  const original = input.run;

  input.run = async (file, args) => {
    const value = await original(file, args);
    const target = args[args.indexOf('--prefix') + 1] ?? '';

    if (args[1] === 'install' && target.includes('rehearsal')) {
      await fs.writeFile(path.join(target, 'lib/node_modules/@fixture/cli/scripts/extra.cjs'),
        '// непроверенный модуль\n');
    }

    return value;
  };

  await assert.rejects(revalidateNpmStrategy(prepared), { code: 'installer_strategy_unverified' });
  assert.equal(await fs.lstat(root).then(() => true, () => false), false);
  assert.equal(calls.some((call) => call[2] === 'install'
    && call.includes('--offline') && !call.includes('--ignore-scripts')), false);
});
