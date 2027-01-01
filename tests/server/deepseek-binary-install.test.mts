import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';

import reviewed from '../../server/src/lib/providerInstall/npmReviewedHooks.json' with { type: 'json' };
import { readEnvFile } from '../../server/src/lib/envFile.ts';
import {
  deepSeekDistributionActions, prepareDeepSeekDistribution,
} from '../../server/src/lib/deepseek/delivery.ts';
import {
  canManageDeepSeekBinary, findLegacyDeepSeekBinary, selectedDeepSeekBinary,
} from '../../server/src/lib/deepseek/distribution.ts';
import {
  resolveDeepSeekRuntimeAsync, type DeepSeekRuntimeConfig,
} from '../../server/src/lib/deepseek/runtimeProcess.ts';
import { sha256, sha256File } from '../../shared/node/hash.ts';
import { runtimeInfoFixture } from '../helpers/deepseekMetadataFixture.mts';

type ResolveRelease = NonNullable<Parameters<typeof prepareDeepSeekDistribution>[3]>;

/**
 * Подменяет границу npm проверяемым argv. Установленный launcher отвечает JSON
 * по тому же файловому пути, по которому к нему обращается сервер.
 */
async function fixture(t: TestContext, options: {
  tamperHook?: boolean;
  invalidProtocol?: boolean;
  installerConflict?: boolean;
  tamperIntegrity?: boolean;
} = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'grigdesk-dsh-npm-'));
  const home = path.join(root, 'home');
  const prefix = path.join(home, 'npm');
  const prefixBin = path.join(prefix, 'bin');
  const packageRoot = path.join(prefix, 'lib/node_modules/@grigdesk/dsh');
  const launcher = path.join(packageRoot, 'bin/dsh.mjs');
  const localBin = path.join(home, '.local/bin');
  const dataHome = path.join(home, 'dsh-data');
  const calls = path.join(root, 'npm.jsonl');
  const hookMarker = path.join(root, 'hook-ran');
  const hook = `import fs from 'node:fs';
fs.appendFileSync(${JSON.stringify(hookMarker)}, 'ran\\n');
`;
  const hookFile = 'scripts/postinstall.mjs';
  const integrity = 'sha512-' + Buffer.alloc(64, 13).toString('base64');
  const profiles = ['1.0.0', '1.1.0'].map((version) => ({
    name: '@grigdesk/dsh',
    reviewedVersion: version,
    integrity,
    lifecycle: { postinstall: 'node scripts/postinstall.mjs' },
    files: { [hookFile]: sha256(hook) },
  }));

  const hooks: Array<(typeof reviewed)[number] | (typeof profiles)[number]> = reviewed;

  for (const profile of profiles) {
    hooks.push(profile);
    t.after(() => hooks.splice(hooks.indexOf(profile), 1));
  }

  const tools = path.join(home, 'tools');
  const roots = {
    dataHome: path.join(root, 'data'),
    installationRoot: path.join(root, 'installation'),
    runtimeRoot: path.join(root, 'runtime'),
  };
  const env = {
    HOME: home,
    SHELL: '/bin/bash',
    PATH: `${tools}:/usr/bin:/bin`,
  };

  t.after(() => fs.rm(root, { recursive: true, force: true }));

  for (const dir of [tools, roots.dataHome, prefixBin, localBin]) {
    await fs.mkdir(dir, { recursive: true });
  }

  await fs.writeFile(path.join(root, 'VERSION'), '1.0.0\n');
  await fs.symlink(process.execPath, path.join(tools, 'node'));
  await fs.writeFile(path.join(home, '.bashrc'), `export PATH=${JSON.stringify(env.PATH)}\n`);
  await fs.writeFile(path.join(home, '.bash_profile'), 'source ~/.bashrc\n');

  if (options.installerConflict) {
    await fs.writeFile(path.join(prefixBin, 'dsh'), 'foreign command', { mode: 0o755 });
  }

  const info = runtimeInfoFixture();
  const foreign = path.join(home, 'foreign-deepseek');
  const script = (version: string) => `#!${process.execPath}
const info = ${JSON.stringify({ ...info, binaryVersion: version })};
console.log(process.argv.includes('--version') ? 'DSH ' + info.upstreamVersion : JSON.stringify(info));
`;

  await fs.writeFile(foreign, script('1.0.0'), { mode: 0o755 });

  const launcherScript = `
import fs from 'node:fs/promises';
import path from 'node:path';
const dataHome = ${JSON.stringify(dataHome)};
const version = (await fs.readFile(new URL('../version', import.meta.url), 'utf8')).trim();
const binary = path.join(dataHome, 'current', 'deepseek');
const action = process.argv[2];
if (action === '--version') {
  console.log(${JSON.stringify(info.upstreamVersion)});
  process.exit(0);
}
if (action === 'remove') {
  await fs.rm(dataHome, { recursive: true, force: true });
  console.log(JSON.stringify({ warnings: [] }));
  process.exit(0);
}
if (${Boolean(options.invalidProtocol)} && action === 'install') {
  console.log('legacy protocol');
  process.exit(0);
}
if (action === 'install') {
  const stage = process.env.GRIGDESK_DSH_STAGE;
  if (!stage || !process.env.GRIGDESK_DSH_APPROVED_SHA256) {
    process.exit(1);
  }
  const directory = path.join(dataHome, 'versions', 'v' + version);
  await fs.mkdir(directory, { recursive: true });
  await fs.copyFile(path.join(stage, 'deepseek'), path.join(directory, 'deepseek'));
  const current = path.join(dataHome, 'current');
  await fs.rm(current, { force: true });
  await fs.symlink(directory, current);
}
console.log(JSON.stringify({
  version, binary, dataHome, warnings: [],
  installedVersions: await fs.readdir(path.join(dataHome, 'versions')),
}));
`;
  const versionScripts = Object.fromEntries(['1.0.0', '1.1.0'].map((version) => [version, script(version)]));
  const npmScript = `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const [action, ...args] = process.argv.slice(2);
const prefix = ${JSON.stringify(prefix)};
const target = args[args.indexOf('--prefix') + 1];
const root = path.join(target, 'lib/node_modules/@grigdesk/dsh');
const launcher = path.join(root, 'bin/dsh.mjs');
const inspected = args.includes('--ignore-scripts');
if (action === 'view') {
  console.log(JSON.stringify(${JSON.stringify(options.tamperIntegrity ? 'sha512-ZGlmZmVyZW50' : integrity)}));
  process.exit(0);
}
if (action === 'prefix') {
  console.log(prefix);
  process.exit(0);
}
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify([action, ...args]) + '\\n');
const alias = path.join(target, 'bin', 'dsh');
if (action === 'uninstall') {
  fs.rmSync(root, { recursive: true });
  fs.rmSync(alias, { force: true });
} else {
  const version = args.find((entry) => entry.startsWith('@grigdesk/dsh@')).split('@').at(-1);
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  const hook = path.join(root, ${JSON.stringify(hookFile)});
  fs.writeFileSync(hook, ${JSON.stringify(options.tamperHook ? hook + '// unexpected change' : hook)});
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({
    name: '@grigdesk/dsh', version, scripts: { postinstall: 'node scripts/postinstall.mjs' },
  }));
  if (inspected) {
    process.exit(0);
  }
  require('node:child_process').execFileSync(process.execPath, [hook]);
  const versions = ${JSON.stringify(versionScripts)};
  const file = path.join(process.env.GRIGDESK_DSH_STAGE, 'deepseek');
  fs.writeFileSync(file, versions[version], { mode: 0o755 });
  fs.mkdirSync(path.dirname(launcher), { recursive: true });
  fs.writeFileSync(launcher, '#!'+process.execPath+'\\n'+${JSON.stringify(launcherScript)}, { mode: 0o755 });
  fs.writeFileSync(path.join(root, 'version'), version);
  // Как настоящий npm: ссылка bin заменяет прежнюю запись в своём префиксе.
  fs.rmSync(alias, { force: true });
  fs.symlinkSync(launcher, alias);
}
`;

  await fs.writeFile(path.join(tools, 'npm'), npmScript, { mode: 0o755 });

  const envPath = path.join(roots.dataHome, '.env');
  const config: DeepSeekRuntimeConfig & { envPath: string } = {
    rootDir: root,
    deepseekBin: foreign,
    deepseekBinOverride: foreign,
    envPath,
  };

  await fs.writeFile(envPath, `GRIGDESK_DEEPSEEK_BIN=${foreign}\nUNRELATED=keep\n`);

  const environment = {
    home,
    scratch: path.join(root, 'scratch'),
    env,
    roots,
    activeBindings: [],
  };
  let latest = '1.0.0';

  /**
   * Выбор релиза фиксирует версию и хэш ожидаемого ELF, как реальный ответ каталога.
   * Файл для расчёта хэша лежит отдельно от установки, которую меняет npm.
   */
  const resolveRelease: ResolveRelease = async ({ tag, hostContract }) => {
    const version = tag?.slice(1) ?? latest;
    const digestFile = path.join(root, 'expected-elf');

    await fs.writeFile(digestFile, script(version));

    const asset = {
      ...info,
      file: 'dsh-linux-x64',
      size: (await fs.stat(digestFile)).size,
      sha256: await sha256File(digestFile),
      binaryVersion: version,
      glm: { ...hostContract.glm, admission: ['api' as const] },
    };

    return {
      asset,
      manifest: {
        format: 1,
        tag: `v${version}`,
        createdAt: '',
        minServerVersion: null,
        hostContract,
        assets: [asset],
      },
    };
  };

  return {
    config,
    calls,
    dataHome,
    home,
    hookMarker,
    foreign,
    envPath,
    prefix,
    packageRoot,
    environment,
    resolveRelease,
    setLatest(version: string) {
      latest = version;
    },
  };
}

test('карточка переключает внешний ELF на пакет и обслуживает версии одним npm-маршрутом', async (t) => {
  const box = await fixture(t);
  const { config, environment, resolveRelease, prefix, packageRoot, foreign } = box;
  const signal = new AbortController().signal;
  const originalSha = await sha256File(foreign);

  assert.equal(canManageDeepSeekBinary(config), false);

  const plan = await prepareDeepSeekDistribution(config, { action: 'install' }, environment, resolveRelease);

  assert.equal(plan.target, packageRoot);
  assert.equal(plan.external, true);
  assert.match(plan.command, /npm i -g @grigdesk\/dsh@1\.0\.0/u);

  const result = await plan.run(signal, async () => {});
  const stored = await readEnvFile(box.envPath);

  const bashrc = await fs.readFile(path.join(environment.home, '.bashrc'), 'utf8');

  assert.ok(bashrc.includes(path.join(prefix, 'bin')));
  assert.equal(result.version, '1.0.0');
  // Стандартный этап терминала npm-исполнителей: блок PATH записан, dsh --version проверен.
  // Отчёт пакета больше не содержит команд, поэтому поля commands в результате нет.
  assert.equal(result.terminal?.status, 'ready');
  assert.equal(result.commands, undefined);
  assert.ok(!result.warnings.some(({ code }) => code === 'terminal_command_conflict'));

  const current = path.join(box.dataHome, 'current/deepseek');

  assert.equal(stored.GRIGDESK_DEEPSEEK_BIN, current);
  assert.equal(selectedDeepSeekBinary(config), current);
  assert.equal(await fs.readFile(box.hookMarker, 'utf8'), 'ran\n');
  assert.equal(stored.UNRELATED, 'keep');
  assert.equal(await sha256File(foreign), originalSha);
  assert.equal(canManageDeepSeekBinary(config), true);

  box.setLatest('1.1.0');

  for (const action of ['update', 'reinstall', 'rollback', 'uninstall'] as const) {
    if (action === 'rollback') {
      assert.equal((await deepSeekDistributionActions(config)).rollbackTag, 'v1.0.0');
    }

    const next = await prepareDeepSeekDistribution(config, { action }, environment, resolveRelease);

    await next.run(signal, async () => {});

    if (action === 'update') {
      assert.equal(selectedDeepSeekBinary(config), current);
      assert.equal(await fs.realpath(current), path.join(box.dataHome, 'versions/v1.1.0/deepseek'));
    }
  }

  const commands = (await fs.readFile(box.calls, 'utf8')).trim().split('\n')
    .map((line) => JSON.parse(line))
    .filter((args) => !args.includes('--ignore-scripts') || args[0] === 'uninstall');

  assert.deepEqual(commands.map((args) => args.slice(0, 3)), [
    ['i', '-g', '@grigdesk/dsh@1.0.0'],
    ['i', '-g', '@grigdesk/dsh@1.1.0'],
    ['i', '-g', '@grigdesk/dsh@1.1.0'],
    ['i', '-g', '@grigdesk/dsh@1.0.0'],
    ['uninstall', '-g', '@grigdesk/dsh'],
  ]);
  assert.ok(commands.every((args) => args.includes(prefix)));
  assert.equal(selectedDeepSeekBinary(config), '');
  assert.equal((await readEnvFile(box.envPath)).GRIGDESK_DEEPSEEK_BIN, undefined);
  assert.equal(await sha256File(foreign), originalSha);
});

test('отказ проверки или отмена обновления сохраняют текущий ELF для новых ходов', async (t) => {
  const box = await fixture(t);
  const { config, environment, resolveRelease } = box;
  const signal = AbortSignal.timeout(30000);
  const install = await prepareDeepSeekDistribution(config, { action: 'install' },
    environment, resolveRelease);

  await install.run(signal, async () => {});

  const old = await resolveDeepSeekRuntimeAsync(config);
  const before = await fs.realpath(old.command);

  box.setLatest('1.1.0');

  for (const reason of ['sha', 'build', 'cancel']) {
    const controller = new AbortController();
    const update = await prepareDeepSeekDistribution(config, { action: 'update' }, environment,
      async (params) => {
        const expected = await resolveRelease(params);

        if (reason === 'sha') {
          expected.asset.sha256 = 'f'.repeat(64);
        }
        if (reason === 'build') {
          expected.asset.buildId = 'другая сборка';
        }

        return expected;
      });
    const run = update.run(controller.signal, async (phase) => {
      if (phase === 'version') {
        assert.equal(await fs.realpath(old.command), before);

        if (reason === 'cancel') {
          controller.abort();
        }
      }
    });

    await assert.rejects(run, reason === 'cancel' ? { name: 'AbortError' } : { code: 'version_unverified' });

    const next = await resolveDeepSeekRuntimeAsync(config);

    assert.ok(next.metadata);
    assert.equal(next.metadata.binaryVersion, '1.0.0');
    assert.equal(await fs.realpath(next.command), before);
    assert.equal((await readEnvFile(box.envPath)).GRIGDESK_DEEPSEEK_BIN, old.command);
    assert.ok(!(await fs.readdir(environment.scratch)).some((entry) => entry.startsWith('dsh-candidate-')));
  }
});

test('прежняя ссылка своего DSH разрешает обновление, посторонняя остаётся конфликтом', async (t) => {
  const box = await fixture(t);
  const { config, environment, resolveRelease } = box;
  const install = await prepareDeepSeekDistribution(config, { action: 'install' },
    environment, resolveRelease);

  await install.run(AbortSignal.timeout(30000), async () => {});
  box.setLatest('1.1.0');

  const link = path.join(box.home, '.local/bin/dsh');
  const target = path.join(box.packageRoot, 'bin/deepseek.mjs');

  await fs.symlink(target, link);

  const update = await prepareDeepSeekDistribution(config, { action: 'update' }, environment, resolveRelease);

  assert.equal(update.targetVersion, '1.1.0');
  assert.equal(await fs.readlink(link), target);
  await fs.unlink(link);
  await fs.symlink(box.foreign, link);
  await assert.rejects(prepareDeepSeekDistribution(config, { action: 'update' }, environment, resolveRelease),
    { code: 'npm_bin_conflict' });
  assert.equal(await fs.readlink(link), box.foreign);
});

test('старая копия с квитанцией работает как внешняя и уступает npm-привязке', async (t) => {
  const box = await fixture(t);
  const { config, environment, resolveRelease } = box;
  const installBin = path.join(environment.roots.installationRoot, 'bin');
  const legacy = path.join(environment.roots.dataHome, 'runtimes/deepseek/bin/deepseek');
  const receipt = `${legacy}.grigdesk-deepseek.json`;

  delete config.deepseekBin;
  delete config.deepseekBinOverride;
  await fs.writeFile(box.envPath, 'UNRELATED=keep\n');
  await fs.mkdir(path.dirname(legacy), { recursive: true });
  await fs.copyFile(box.foreign, legacy);

  assert.equal(findLegacyDeepSeekBinary(environment.roots.dataHome, installBin), undefined);
  await fs.writeFile(receipt, 'не JSON');
  assert.equal(findLegacyDeepSeekBinary(environment.roots.dataHome, installBin), legacy);

  // Маркер прежнего установщика об осознанном удалении не возвращает копию как внешнюю.
  await fs.writeFile(`${legacy}.disable-fallback`, '');
  assert.equal(findLegacyDeepSeekBinary(environment.roots.dataHome, installBin), undefined);
  await fs.unlink(`${legacy}.disable-fallback`);

  config.deepseekBin = findLegacyDeepSeekBinary(environment.roots.dataHome, installBin);

  assert.equal(selectedDeepSeekBinary(config), legacy);
  assert.equal(canManageDeepSeekBinary(config), false);

  const plan = await prepareDeepSeekDistribution(config, { action: 'install' }, environment, resolveRelease);

  assert.equal(plan.external, true);
  await plan.run(AbortSignal.timeout(30_000), async () => {});
  assert.equal(selectedDeepSeekBinary(config), path.join(box.dataHome, 'current/deepseek'));
  assert.equal(canManageDeepSeekBinary(config), true);
  assert.equal(await fs.readFile(receipt, 'utf8'), 'не JSON');
  assert.equal(await sha256File(legacy), await sha256File(box.foreign));

  await fs.unlink(receipt);
  await fs.mkdir(installBin, { recursive: true });

  const installed = path.join(installBin, 'deepseek');

  await fs.copyFile(legacy, installed);
  await fs.writeFile(`${installed}.grigdesk-deepseek.json`, '{}');

  assert.equal(findLegacyDeepSeekBinary(environment.roots.dataHome, installBin), installed);
});

test('удаление пакета предупреждает, что прежняя копия снова станет внешней', async (t) => {
  const box = await fixture(t);
  const { config, environment, resolveRelease } = box;
  const installBin = path.join(environment.roots.installationRoot, 'bin');
  const run = (plan: Awaited<ReturnType<typeof prepareDeepSeekDistribution>>) =>
    plan.run(AbortSignal.timeout(30_000), async () => {});

  await fs.mkdir(installBin, { recursive: true });
  await fs.copyFile(box.foreign, path.join(installBin, 'deepseek'));
  await fs.writeFile(path.join(installBin, 'deepseek.grigdesk-deepseek.json'), '{}');
  await run(await prepareDeepSeekDistribution(config, { action: 'install' }, environment, resolveRelease));

  const result = await run(await prepareDeepSeekDistribution(config, { action: 'uninstall' },
    environment, resolveRelease));

  assert.ok(result?.warnings.some(({ code }) => code === 'deepseek_legacy_copy'));
  assert.equal(selectedDeepSeekBinary(config), '');
  assert.ok(await fs.stat(path.join(installBin, 'deepseek')).then(() => true));
});

for (const options of [{ tamperHook: true }, { tamperIntegrity: true }]) {
  const changed = options.tamperHook ? 'postinstall' : 'integrity';

  test(`изменённый ${changed} отклоняется до запуска хука`, async (t) => {
    const box = await fixture(t, options);
    const plan = await prepareDeepSeekDistribution(box.config, { action: 'install' },
      box.environment, box.resolveRelease);

    await assert.rejects(plan.run(AbortSignal.timeout(30_000), async () => {}),
      { code: 'installer_strategy_unverified' });
    await assert.rejects(fs.stat(box.hookMarker), { code: 'ENOENT' });
    await assert.rejects(fs.stat(box.packageRoot), { code: 'ENOENT' });
  });
}

test('чужая команда на месте npm bin даёт npm_bin_conflict до установки, как у остальных npm-исполнителей',
  async (t) => {
    const box = await fixture(t, { installerConflict: true });

    await assert.rejects(
      prepareDeepSeekDistribution(box.config, { action: 'install' }, box.environment, box.resolveRelease),
      { code: 'npm_bin_conflict' },
    );
    assert.equal(await fs.readFile(path.join(box.prefix, 'bin/dsh'), 'utf8'), 'foreign command');
    await assert.rejects(fs.stat(box.calls), { code: 'ENOENT' });
  });

test('занятый npm-префикс при первой установке уходит в ~/.local с предупреждением', async (t) => {
  const box = await fixture(t);
  const { config, environment, resolveRelease, prefix } = box;

  await fs.rm(path.join(prefix, 'bin'), { recursive: true });
  await fs.writeFile(path.join(prefix, 'bin'), 'занято');

  const plan = await prepareDeepSeekDistribution(config, { action: 'install' }, environment, resolveRelease);

  assert.equal(plan.prefix, path.join(box.home, '.local'));
  assert.ok(plan.warnings.some(({ code }) => code === 'npm_prefix_fallback'));
  await plan.run(AbortSignal.timeout(30_000), async () => {});
  assert.equal(selectedDeepSeekBinary(config), path.join(box.dataHome, 'current/deepseek'));
});

test('занятый npm-префикс привязанного пакета даёт npm_prefix_unwritable до установки', async (t) => {
  const box = await fixture(t);
  const { config, environment, resolveRelease, prefix } = box;

  await (await prepareDeepSeekDistribution(config, { action: 'install' }, environment, resolveRelease))
    .run(AbortSignal.timeout(30_000), async () => {});
  await fs.rename(path.join(prefix, 'bin'), path.join(prefix, 'bin-moved'));
  await fs.writeFile(path.join(prefix, 'bin'), 'занято');

  const calls = await fs.readFile(box.calls, 'utf8');

  await assert.rejects(
    prepareDeepSeekDistribution(config, { action: 'reinstall' }, environment, resolveRelease),
    { code: 'npm_prefix_unwritable' },
  );
  await assert.rejects(
    prepareDeepSeekDistribution(config, { action: 'uninstall' }, environment, resolveRelease),
    { code: 'npm_prefix_unwritable' },
  );
  assert.equal(await fs.readFile(box.calls, 'utf8'), calls);
});

test('действующая привязка без ссылки даёт conflict в статусе терминала, как у остальных npm-исполнителей',
  async (t) => {
    const box = await fixture(t);
    const { config, environment, resolveRelease, prefix } = box;
    const run = (plan: Awaited<ReturnType<typeof prepareDeepSeekDistribution>>) =>
      plan.run(AbortSignal.timeout(30_000), async () => {});

    await run(await prepareDeepSeekDistribution(config, { action: 'install' }, environment, resolveRelease));

    // Привязка действующая и перечислена в activeBindings, но файл ссылки исчез:
    // порядок каталогов PATH не разрешает активное имя, блок не пишется.
    await fs.unlink(path.join(prefix, 'bin', 'dsh'));

    const shadowed = {
      ...environment,
      activeBindings: [{ name: 'dsh', directory: path.join(prefix, 'bin') }],
    };
    const result = await run(await prepareDeepSeekDistribution(config, { action: 'reinstall' }, shadowed,
      resolveRelease));

    assert.equal(result.terminal?.status, 'conflict');
    assert.equal(result.terminal?.reason, 'terminal_command_conflict');
    assert.ok(result.warnings.some(({ code }) => code === 'terminal_command_conflict'));
    assert.equal(selectedDeepSeekBinary(config), path.join(box.dataHome, 'current/deepseek'));
  });

test('DSH 0.2.8 допускается к подтверждению, подмена скриптов этого выпуска запрещена', async (t) => {
  const box = await fixture(t);
  const profile = reviewed.find((item) => item.name === '@grigdesk/dsh' && item.reviewedVersion === '0.2.8');

  assert.ok(profile);
  assert.equal(profile.integrity,
    'sha512-K/VqbLv4FpnACmZ4q9y1IXWHC8LqoWE7PfAtXGNrvF9r1P4gzbuDVBDZYLyGsvhhJXXLXYRELOFKQ/xv/ckB1Q==');
  assert.deepEqual(profile.lifecycle, { postinstall: 'node scripts/postinstall.mjs' });
  assert.deepEqual(Object.keys(profile.files).sort(), [
    'bin/dsh.mjs', 'bin/launcher.mjs', 'scripts/lib/install.mjs', 'scripts/lib/layout.mjs',
    'scripts/lib/platform.mjs', 'scripts/postinstall.mjs',
  ]);

  box.setLatest('0.2.8');

  const plan = await prepareDeepSeekDistribution(box.config, { action: 'install' }, box.environment,
    box.resolveRelease);

  assert.equal(plan.external, true);
  assert.equal(plan.targetVersion, '0.2.8');
  await assert.rejects(fs.stat(box.calls), { code: 'ENOENT' });
  await assert.rejects(plan.run(new AbortController().signal, async () => {}),
    { code: 'installer_strategy_unverified' });
  await assert.rejects(fs.stat(box.hookMarker), { code: 'ENOENT' });
});

test('выпуск без проверенного профиля не доходит до подтверждения', async (t) => {
  const box = await fixture(t);
  const profile = reviewed.find((entry) => entry.name === '@grigdesk/dsh'
    && entry.reviewedVersion === '1.0.0')!;

  profile.reviewedVersion = '0.0.0';
  t.after(() => {
    profile.reviewedVersion = '1.0.0';
  });

  await assert.rejects(prepareDeepSeekDistribution(box.config, { action: 'install' }, box.environment,
    box.resolveRelease), { code: 'installer_strategy_unverified' });
  await assert.rejects(fs.stat(box.calls), { code: 'ENOENT' });
});

test('устаревший launcher даёт deepseek_package_protocol до привязки', async (t) => {
  const box = await fixture(t, { invalidProtocol: true });
  const plan = await prepareDeepSeekDistribution(box.config, { action: 'install' },
    box.environment, box.resolveRelease);

  await assert.rejects(plan.run(AbortSignal.timeout(30_000), async () => {}),
    { code: 'deepseek_package_protocol' });
  assert.equal(selectedDeepSeekBinary(box.config), box.foreign);
});

test('исчезнувший npm-пакет можно восстановить или отвязать даже без npm', async (t) => {
  const box = await fixture(t);
  const { config, environment, resolveRelease } = box;
  const run = (plan: Awaited<ReturnType<typeof prepareDeepSeekDistribution>>) =>
    plan.run(AbortSignal.timeout(30_000), async () => {});
  const install = await prepareDeepSeekDistribution(config, { action: 'install' },
    environment, resolveRelease);

  await run(install);
  await fs.rm(box.packageRoot, { recursive: true });

  const actions = await deepSeekDistributionActions(config);

  assert.ok(actions.packageUnavailable);
  assert.ok(actions.canUninstall);
  assert.equal(actions.canRollback, false);
  await assert.rejects(prepareDeepSeekDistribution(config, { action: 'rollback' },
    environment, resolveRelease), { code: 'deepseek_package_unavailable' });
  await prepareDeepSeekDistribution(config, { action: 'install' }, environment, resolveRelease);

  const repair = await prepareDeepSeekDistribution(config, { action: 'reinstall' },
    environment, resolveRelease);

  await run(repair);
  assert.equal((await deepSeekDistributionActions(config)).packageUnavailable, false);
  await fs.rm(box.packageRoot, { recursive: true });

  const calls = await fs.readFile(box.calls, 'utf8');
  const uninstall = await prepareDeepSeekDistribution(config, { action: 'uninstall' },
    { ...environment, env: {} }, resolveRelease);

  // Команда остаётся на месте: клиент отвергает подготовку с пустой командой.
  assert.match(uninstall.command, /^npm uninstall -g @grigdesk\/dsh --prefix /u);
  assert.ok(uninstall.warnings.some(({ code }) => code === 'deepseek_package_detached'));

  await run(uninstall);
  assert.equal(await fs.readFile(box.calls, 'utf8'), calls);
  assert.equal(selectedDeepSeekBinary(config), '');
  assert.equal((await readEnvFile(box.envPath)).GRIGDESK_DEEPSEEK_NPM_BINDING, undefined);
  assert.ok((await fs.stat(path.join(box.dataHome, 'current/deepseek'))).isFile());
});
