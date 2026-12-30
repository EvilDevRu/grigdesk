import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import rawHost from '../../server/deepseek-host-contract.json' with { type: 'json' };
import { sha256 } from '../../shared/node/hash.ts';
import { prepareWindowsHarness } from '../../server/src/lib/deepseek/windowsDelivery.ts';
import type { DeepSeekRuntimeConfig } from '../../server/src/lib/deepseek/runtimeProcess.ts';
import { readEnvFile } from '../../server/src/lib/envFile.ts';
import {
  compareHarnessVersions, resolveHarnessRelease,
} from '../../server/src/lib/deepseek/distributionSource.ts';
import { decodeDeepSeekHostContract } from '../../shared/chat/deepSeekBinary.ts';
import { runtimeInfoFixture } from '../helpers/deepseekMetadataFixture.mts';

// Местная предварительная версия не должна выводить из строя карточки
// соседних исполнителей при обнаружении опубликованного стабильного выпуска.
test('Harness: сравнение стабильных и предварительных версий независимо от версии GrigDesk', () => {
  assert.equal(compareHarnessVersions('0.2.6', '0.2.7-rc.3'), -1);
  assert.equal(compareHarnessVersions('0.2.7', '0.2.7-rc.3'), 1);
  assert.equal(compareHarnessVersions('0.2.7-rc.11', '0.2.7-rc.3'), 1);
  assert.equal(compareHarnessVersions('0.2.7-rc.3', '0.2.7-rc.3'), 0);
  assert.equal(compareHarnessVersions('0.3.0', 'local'), null);
  assert.equal(compareHarnessVersions('broken', '0.3.0'), null);
});

const hostContract = decodeDeepSeekHostContract(rawHost);
const npmPath = '/%40grigdesk%2Fdsh/';
const tagPath = '/EvilDevRu/grigdesk-dsh/releases/download/v1.0.0/manifest.json';

/**
 * Фикстура имитирует два документа каталога. Любой запрос файла ELF,
 * сторонней цели или другого релиза сразу ломает тест.
 */
function source() {
  const info = runtimeInfoFixture();
  const metadata = {
    name: '@grigdesk/dsh',
    version: '1.0.0',
    grigdeskDshProtocol: 2,
  };
  const manifest = {
    format: 1,
    tag: 'v1.0.0',
    createdAt: '2026-11-27T00:00:00Z',
    minServerVersion: '1.0.0' as string | null,
    hostContract: structuredClone(hostContract),
    assets: [{
      file: 'dsh-linux-x64',
      platform: 'linux',
      arch: 'x64',
      binaryVersion: '1.0.0',
      upstreamVersion: info.upstreamVersion,
      sha256: 'a'.repeat(64),
      size: 1024,
      packageId: info.packageId,
      buildId: info.buildId,
      capabilities: info.capabilities,
      workerNode: info.workerNode,
      glm: { ...hostContract.glm, admission: ['api'] },
    }],
  };
  const requests: string[] = [];
  const options = {
    hostContract,
    platform: 'linux',
    arch: 'x64',
    serverVersion: '1.0.0',
    /**
     * Записывает пути и обслуживает только npm и манифест совместимости.
     * Загрузка любого актива должна завершиться утверждением о пути.
     */
    async fetch(input: string | URL | Request) {
      const url = new URL(input instanceof Request ? input.url : input);

      requests.push(url.pathname);

      if ([npmPath + 'latest', npmPath + metadata.version].includes(url.pathname)) {
        return Response.json(metadata);
      }

      assert.equal(url.pathname, tagPath);

      return Response.json(manifest);
    },
  };

  return {
    metadata,
    manifest,
    options,
    requests,
  };
}

test('npm latest и явный тег подтверждают версию по реестру и одному manifest', async () => {
  for (const tag of [undefined, 'v1.0.0']) {
    const { options, requests } = source();
    const result = await resolveHarnessRelease({ ...options, tag });

    assert.equal(result.manifest.tag, 'v1.0.0');
    assert.equal(result.asset.file, 'dsh-linux-x64');
    assert.deepEqual(requests, [npmPath + (tag ? '1.0.0' : 'latest'), tagPath]);
  }
});

test('устаревший пакет и смена выбранного latest закрывают подготовку до запроса manifest', async () => {
  const { metadata, options, requests } = source();

  await assert.rejects(resolveHarnessRelease({ ...options, expectedTag: 'v0.9.0' }), {
    code: 'preparation_changed',
  });
  // Протокол 1 сообщал команды терминала; такой выпуск новый сервер не принимает.
  for (const protocol of [1, 0]) {
    metadata.grigdeskDshProtocol = protocol;
    await assert.rejects(resolveHarnessRelease(options), { code: 'deepseek_package_protocol' });
  }

  assert.deepEqual(requests, [npmPath + 'latest', npmPath + 'latest', npmPath + 'latest']);
});

test('платформа, версия сервера и режим GLM проверяются при выборе выпуска', async () => {
  const { options, manifest } = source();

  await assert.rejects(resolveHarnessRelease({ ...options, arch: 'arm64' }), {
    code: 'deepseek_release_asset_missing',
  });
  await assert.rejects(resolveHarnessRelease({ ...options, serverVersion: '0.9.0' }), {
    code: 'deepseek_release_server_too_old',
  });
  await assert.rejects(resolveHarnessRelease({ ...options, glmMode: 'coding-plan' }), {
    code: 'deepseek_glm_unadmitted',
  });

  manifest.minServerVersion = null;
  assert.equal((await resolveHarnessRelease({ ...options, serverVersion: '0.9.0' })).asset.arch, 'x64');
  manifest.hostContract.glm.profileRevision += '-other';
  await assert.rejects(resolveHarnessRelease(options), { code: 'deepseek_release_host_contract_mismatch' });
});

test('номер ELF должен совпасть с npm, а manifest — с точным тегом', async () => {
  const { manifest, options } = source();

  manifest.assets[0]!.binaryVersion = '1.1.0';
  await assert.rejects(resolveHarnessRelease(options), { code: 'deepseek_release_manifest_invalid' });
  manifest.tag = 'v1.1.0';
  await assert.rejects(resolveHarnessRelease(options), { code: 'deepseek_release_manifest_invalid' });
  manifest.tag = 'v1.0.0';
  manifest.assets[0]!.sha256 = 'invalid';
  await assert.rejects(resolveHarnessRelease(options), { code: 'deepseek_release_manifest_invalid' });
});

test('Windows Harness подключает только проверенный EXE и отклоняет подмену до активации',
  { skip: process.platform !== 'linux' }, async (t) => {
    const { manifest, options } = source();
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'harness-win-fixture-'));
    const bytes = 'fixture Windows executable';
    const binKey = 'TEST_HARNESS_BIN';
    const bindingKey = 'TEST_HARNESS_BINDING';
    const dataHome = path.join(home, 'provider data with spaces');
    const config: DeepSeekRuntimeConfig & { envPath: string } = {
      envPath: path.join(home, '.env'),
    };
    const env: NodeJS.ProcessEnv = {};
    let replacement = 'tampered';
    let probes = 0;

    t.after(() => fs.rm(home, { recursive: true, force: true }));
    await fs.writeFile(config.envPath, 'OTHER=original\n');
    Object.assign(manifest.assets[0]!, {
      file: 'dsh-win32-x64.exe',
      platform: 'win32',
      size: Buffer.byteLength(bytes),
      sha256: sha256(bytes),
    });

    const plan = await prepareWindowsHarness({
      config,
      request: { action: 'install' },
      environment: {
        env,
        home,
        scratch: path.join(home, 'scratch'),
        roots: {
          dataHome,
          runtimeRoot: path.join(home, 'runtime'),
          installationRoot: path.join(home, 'app'),
        },
        activeBindings: [],
      },
      defaultGlmMode: 'api',
      binKey,
      bindingKey,
      resolveRelease: (tag, expectedTag, glmMode) => resolveHarnessRelease({
        ...options,
        platform: 'win32',
        tag,
        expectedTag,
        glmMode,
      }),
    }, {
      fetcher: async () => new Response(replacement),
      probe: async () => {
        probes += 1;

        return {
          ...runtimeInfoFixture(),
          binaryVersion: '1.0.0',
        };
      },
    });

    assert.equal(plan.targetVersion, '1.0.0');
    assert.match(plan.command, /dsh-win32-x64[.]exe$/u);
    await assert.rejects(fs.stat(dataHome), { code: 'ENOENT' });
    await assert.rejects(plan.run(AbortSignal.timeout(10_000), async () => {}),
      /release_download_integrity/u);
    assert.equal(probes, 0);
    assert.equal((await readEnvFile(config.envPath))[binKey], undefined);
    replacement = bytes;

    const ready = await plan.run(AbortSignal.timeout(10_000), async () => {});

    assert.equal(ready.version, '1.0.0');
    assert.equal(probes, 1);
    assert.equal(await fs.readFile(config.deepseekBin!, 'utf8'), bytes);
    assert.equal(env[binKey], undefined);
    assert.equal((await readEnvFile(config.envPath))[binKey], undefined);
    assert.equal(config.deepseekNpmBinding?.kind, 'windows-release');
    assert.deepEqual(JSON.parse(Buffer.from(env[bindingKey]!, 'base64url').toString('utf8')),
      config.deepseekNpmBinding);
  });
