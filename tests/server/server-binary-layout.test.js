import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { createRuntimeContextPlugin } from '../../server/scripts/sea/context.mts';
import { createModuleUrlsPlugin } from '../../server/scripts/sea/moduleUrls.mts';
import { stageFactoryCandidate } from '../../server/scripts/binary/factoryCandidate.mts';
import { createPackageEngines } from '../../server/src/lib/showcase/voice/packageEngine.ts';
import { voiceCatalog } from '../../server/src/lib/sound/voices.ts';
import { testFactoryBinary } from '../helpers/factoryBinary.mjs';
import { createFakeShowcaseVoice } from './helpers/showcaseVoice.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(new URL('../../server/package.json', import.meta.url));
const { build } = require('esbuild');

/**
 * Реальный compiled helper живёт внутри D, а внешний ELF — в отдельной установке.
 * HOME, данные, Node link и все probes принадлежат одноразовой фикстуре.
 */
async function fixture(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'grigdesk-binary-layout-'));
  const home = path.join(base, 'home');
  const data = path.join(base, 'data');
  const root = path.join(data, 'runtimes/server/packages', 'a'.repeat(64));
  const installation = path.join(base, 'installation');
  const binary = path.join(installation, 'bin/grigdesk-server');

  t.after(() => fs.rm(base, { recursive: true, force: true }));
  await fs.mkdir(home);
  await fs.mkdir(path.join(root, 'server/runtime/helpers'), { recursive: true });
  await fs.mkdir(path.join(root, 'runtime/node/bin'), { recursive: true });
  await fs.mkdir(path.dirname(binary), { recursive: true });
  await fs.writeFile(binary, 'ELF');
  await fs.symlink(process.execPath, path.join(root, 'runtime/node/bin/node'));

  return {
    root,
    installation,
    data,
    home,
    env: {
      PATH: '/usr/bin:/bin',
      HOME: home,
      GRIGDESK_HOME: data,
      GRIGDESK_SERVER_BINARY: binary,
    },
  };
}

/**
 * Сборка использует настоящие URL/context plugins, без замены проверяемого guard.
 * Source fixture меняет только build context и сохраняет прежний запрет пересечения с кодом.
 */
async function compile(input, contents, source = false) {
  const file = path.join(input.root, 'server/runtime/helpers', source ? 'source.mjs' : 'packaged.mjs');
  const urls = createModuleUrlsPlugin({
    root: ROOT,
    runtimeModule: path.join(ROOT, 'server/src/lib/runtimePaths.ts'),
  });
  const context = source ? {
    name: 'fixture-source-context',
    setup(builder) {
      builder.onLoad({ filter: /runtimeBuildContext\.ts$/ }, () => ({
        contents: `export const runtimeBuildContext = () => (${JSON.stringify({
          mode: 'source',
          root: input.root,
          execPath: process.execPath,
        })});`,
        loader: 'ts',
      }));
    },
  } : createRuntimeContextPlugin(ROOT, 'helper');
  const result = await build({
    stdin: {
      contents,
      resolveDir: ROOT,
      loader: 'ts',
    },
    outfile: file,
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external',
    plugins: [context, urls.plugin],
    logLevel: 'silent',
  });

  assert.deepEqual(result.warnings, []);

  return file;
}

test('SB06: compiled R внутри D проходит boot guard, lock хранит фактический R', async (t) => {
  const input = await fixture(t);
  const entry = await compile(input, [
    'import "./server/src/startDataHome.ts";',
    'import fs from "node:fs";',
    'process.stdout.write(fs.readFileSync(process.env.GRIGDESK_HOME + "/state/server.lock", "utf8"));',
  ].join('\n'));
  const result = spawnSync(process.execPath, [entry], { env: input.env, encoding: 'utf8' });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).root, input.root);
});

test('SB06: source в D и данные внутри I сохраняют отказ 78', async (t) => {
  const input = await fixture(t);
  const source = await compile(input, 'import "./server/src/startDataHome.ts";', true);
  const packaged = await compile(input, 'import "./server/src/startDataHome.ts";');

  for (const [entry, data] of [[source, input.data], [packaged, path.join(input.installation, 'data')]]) {
    const result = spawnSync(process.execPath, [entry], {
      env: { ...input.env, GRIGDESK_HOME: data },
      encoding: 'utf8',
    });

    assert.equal(result.status, 78, result.stderr);
    assert.match(result.stderr, /Папка данных/);
  }
});

test('SB06: dataHomeCheck по умолчанию проверяет I, явный code-root сохраняет source guard', async (t) => {
  const input = await fixture(t);
  const entry = await compile(input, 'import "./server/scripts/dataHomeCheck.mts";');
  const result = spawnSync(process.execPath, [entry], { env: input.env, encoding: 'utf8' });
  const source = spawnSync(process.execPath, [entry, '--code-root', input.root], {
    env: input.env,
    encoding: 'utf8',
  });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(source.status, 78, source.stderr);
});

test('voice: локальный ELF читает каталог из bin/utilities, комплект использует bin', async (t) => {
  const input = await fixture(t);
  const bin = path.join(input.installation, 'bin');
  const local = path.join(bin, 'utilities', 'voice');
  const cli = await createFakeShowcaseVoice(input.home, { ready: ['qwen-token'], russian: true });
  const entry = await compile(input, [
    'import { config } from "./server/src/config.ts";',
    'process.stdout.write(config.showcaseVoiceBin);',
  ].join('\n'));

  // Физическая папка ELF отделена от ресурсов сервера. Каждый запуск читает
  // конфигурацию заново, без настроек машины и без запуска настоящей фабрики.
  function configuredVoice(override = '') {
    const result = spawnSync(process.execPath, [entry], {
      env: {
        ...input.env,
        GRIGDESK_ENGINE_MODE: 'external',
        FACTORY_HOME: input.root,
        GRIGDESK_SHOWCASE_VOICE_BIN: override,
      },
      encoding: 'utf8',
    });

    assert.equal(result.status, 0, result.stderr);

    return result.stdout;
  }

  await fs.mkdir(path.dirname(local), { recursive: true });
  await fs.copyFile(cli.voiceBin, local);
  assert.equal(configuredVoice(), path.join(bin, 'voice'));

  await fs.mkdir(path.join(input.installation, 'tools'));
  await fs.writeFile(path.join(input.installation, 'tools/build-go-utilities.sh'), '');

  const voiceBin = configuredVoice();

  assert.equal(voiceBin, local);
  assert.equal(configuredVoice(cli.voiceBin), cli.voiceBin);

  const engines = createPackageEngines({
    voiceBin,
    voiceDir: cli.voiceDataDir,
    cloudEnv: cli.voiceCloudEnv,
  });
  const catalog = await voiceCatalog(engines, 'qwen-token');
  const token = catalog.profiles.find((item) => item.id === catalog.preferred);

  assert.equal(token?.ready, true);
  assert.ok(token.voices.some((voice) => voice.languages.includes('ru')));
});

test('SB06: DeepSeek и PATH используют I/bin при наличии квитанции, override сохраняется', async (t) => {
  const input = await fixture(t);
  const binary = path.join(input.installation, 'bin/deepseek');

  await fs.writeFile(binary, 'ELF', { mode: 0o755 });
  await fs.writeFile(`${binary}.grigdesk-deepseek.json`, '{}');
  // config читает bundled Go-фабрику комплекта; стейджим её штатным сборщиком.
  await stageFactoryCandidate({
    root: input.root,
    binary: testFactoryBinary(),
    profileAbi: path.join(ROOT, 'engine/lib/delivery_contract.py'),
    os: process.platform,
    arch: process.arch,
  });
  const entry = await compile(input, [
    'import { config } from "./server/src/config.ts";',
    'import { grigDeskCliPath } from "./server/src/lib/cliPath.ts";',
    'import { selectedDeepSeekBinary } from "./server/src/lib/deepseek/distribution.ts";',
    'process.stdout.write(JSON.stringify({',
    '  bin: config.installationBin, selected: selectedDeepSeekBinary(config),',
    '  deepseek: config.deepseekBin,',
    '  path: grigDeskCliPath(config.rootDir, "/usr/bin", config.installationBin),',
    '}));',
  ].join('\n'));

  for (const override of [undefined, '/explicit/deepseek']) {
    const result = spawnSync(process.execPath, [entry], {
      env: {
        ...input.env,
        ...(override ? { GRIGDESK_DEEPSEEK_BIN: override } : {}),
      },
      encoding: 'utf8',
    });

    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), {
      bin: path.join(input.installation, 'bin'),
      selected: override ?? binary,
      deepseek: override ?? path.join(input.installation, 'bin/deepseek'),
      path: `${path.join(input.installation, 'bin')}:/usr/bin`,
    });
  }
});
