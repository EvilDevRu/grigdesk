import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { stageFactoryCandidate } from '../../server/scripts/binary/factoryCandidate.mts';
import { buildHelper } from '../../server/scripts/sea/helpers.mts';
import { copyResources, type ResourceManifest } from '../../server/scripts/sea/resources.mts';
import { testFactoryBinary } from '../helpers/factoryBinary.mjs';
import {
  browserRelaySocket, factoryBrowserRuntimeEnv,
} from '../../server/src/lib/browser/factoryBrowserRuntime.ts';
import { selectedFactoryRuntimeConfig } from '../../server/src/lib/factoryLaunch.ts';
import { routeLaunchEnv } from '../../server/src/lib/factoryRouteCli.ts';

/**
 * Fixture создаёт два разных поколения с настоящими каталогами и файлами helper.
 * Содержимое helper не выполняется: проверяется выбор authority до engine spawn.
 */
async function runtime(root: string, label: string, browser = true, browserModes?: string[]) {
  const runtimeRoot = path.join(root, label);
  const directory = path.join(runtimeRoot, 'server/runtime/helpers');
  const node = path.join(runtimeRoot, 'runtime/node/bin/node');

  await mkdir(directory, { recursive: true });
  await mkdir(path.dirname(node), { recursive: true });
  await writeFile(node, '', { mode: 0o700 });
  await writeFile(path.join(directory, 'factory-browser.mjs'), 'export {};');
  await writeFile(path.join(directory, 'helpers.json'), JSON.stringify({
    schema: 1,
    helpers: [{ id: 'factory-runtime-pin', entry: 'pin.ts' },
      ...(browser ? [{
        id: 'factory-browser',
        entry: 'browser.ts',
        browserModes,
      }] : [])],
  }));

  return {
    packageId: label.repeat(64),
    runtimeRoot,
    node,
    engineHome: path.join(runtimeRoot, 'engine'),
    engineBin: path.join(runtimeRoot, 'engine/bin/factory'),
  };
}

test('R01: B обслуживает A выбранным Node/helper A; extraEnv не меняет host fields', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'browser-pin-'));

  t.after(() => rm(root, { recursive: true, force: true }));

  const a = await runtime(root, 'a');
  const b = await runtime(root, 'b', true, ['offline', 'visibility', 'unknown']);
  const config = {
    dataHome: root,
    rootDir: b.runtimeRoot,
    factoryHome: b.engineHome,
    factoryBin: b.engineBin,
    profilesDir: path.join(root, 'profiles'),
    stateDir: path.join(root, 'state'),
    factoryConfigRoot: path.join(root, 'config'),
    factoryControlDir: path.join(root, 'control'),
    routesDir: path.join(root, 'routes'),
  };

  await stageFactoryCandidate({
    root: a.runtimeRoot,
    binary: testFactoryBinary(),
    profileAbi: path.resolve('engine/lib/delivery_contract.py'),
    os: process.platform,
    arch: process.arch,
  });

  const prepared = selectedFactoryRuntimeConfig(config, a);
  const env = routeLaunchEnv(prepared, {
    GRIGDESK_BROWSER_NODE: '/forged/node',
    GRIGDESK_BROWSER_HELPER: '/forged/helper',
    GRIGDESK_BROWSER_RELAY_SOCKET: '/forged/socket',
    GRIGDESK_BROWSER_MODES: 'offline visibility',
  });

  assert.equal(env.GRIGDESK_BROWSER_NODE, a.node);
  assert.equal(env.GRIGDESK_BROWSER_HELPER,
    path.join(a.runtimeRoot, 'server/runtime/helpers/factory-browser.mjs'));
  assert.equal(env.GRIGDESK_BROWSER_RELAY_SOCKET, browserRelaySocket(root));
  assert.equal(env.GRIGDESK_BROWSER_MODES, '');

  const current = factoryBrowserRuntimeEnv(b, browserRelaySocket(root));

  assert.equal(current.GRIGDESK_BROWSER_MODES, 'offline visibility');
  assert.equal(prepared.factoryBin, a.engineBin);
});

test('R02: старый A без browser entry не заимствует новый helper B; broken manifest — отказ', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'browser-old-pin-'));

  t.after(() => rm(root, { recursive: true, force: true }));

  const a = await runtime(root, 'a', false);
  const env = factoryBrowserRuntimeEnv(a, path.join(root, 'socket'));

  assert.deepEqual(Object.values(env), ['', '', '', '']);
  await writeFile(path.join(a.runtimeRoot, 'server/runtime/helpers/helpers.json'), '{broken');
  assert.throws(() => factoryBrowserRuntimeEnv(a, path.join(root, 'socket')), /каталог|Каталог/u);
});

test('R03: из исходников и поставки план получает режимы настоящего помощника', async (t) => {
  const root = path.resolve(import.meta.dirname, '../..');
  const directory = await mkdtemp(path.join(os.tmpdir(), 'browser-modes-'));

  t.after(() => rm(directory, { recursive: true, force: true }));

  const source = {
    packageId: null,
    runtimeRoot: root,
    engineHome: path.join(root, 'engine'),
    engineBin: testFactoryBinary(),
    node: process.execPath,
  };
  const socket = path.join(directory, 'socket');
  const manifest = 'server/build/helpers.json';
  const resources: ResourceManifest = JSON.parse(await readFile(
    path.join(root, 'server/build/binary-resources.json'), 'utf8',
  ));

  const modes = 'offline visibility grid hover enter upload-csv request-log';

  assert.equal(factoryBrowserRuntimeEnv(source, socket).GRIGDESK_BROWSER_MODES, modes);
  await copyResources(root, directory, {
    ...resources,
    entries: resources.entries.filter((row) => row.source === manifest),
  });

  const helper = await buildHelper({
    root,
    id: 'factory-browser',
    manifestPath: path.join(root, manifest),
    outDir: path.join(directory, 'server/runtime/helpers'),
    workDir: path.join(directory, 'work'),
  });
  const packaged = factoryBrowserRuntimeEnv({
    ...source,
    packageId: 'c'.repeat(64),
    runtimeRoot: directory,
  }, socket);

  assert.equal(packaged.GRIGDESK_BROWSER_HELPER, helper.file);
  assert.equal(packaged.GRIGDESK_BROWSER_MODES, modes);
});
