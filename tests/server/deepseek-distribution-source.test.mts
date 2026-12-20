import assert from 'node:assert/strict';
import test from 'node:test';

import rawHost from '../../server/deepseek-host-contract.json' with { type: 'json' };
import { resolveHarnessRelease } from '../../server/src/lib/deepseek/distributionSource.ts';
import { decodeDeepSeekHostContract } from '../../shared/chat/deepSeekBinary.ts';
import { runtimeInfoFixture } from '../helpers/deepseekMetadataFixture.mts';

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
