import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { decodeDeepSeekHostContract } from '../../shared/chat/deepSeekBinary.ts';
import { sha256 } from '../../shared/node/hash.ts';
import {
  assertDeepSeekReleaseMinServerVersion, decodeDeepSeekReleaseManifest,
  parseDeepSeekSha256Sidecar,
} from '../../shared/node/deepSeekRelease.ts';
import {
  fetchDeepSeekRelease, LATEST_RELEASE, resolveHarnessRelease,
} from '../../server/src/lib/deepseek/distributionSource.ts';
import { compareSemVer } from '../../server/src/lib/releaseCommon.ts';

const run = promisify(execFile);
const repository = fileURLToPath(new URL('../..', import.meta.url));
const cli = path.join(repository, 'server/scripts/deepseekInstall.mts');
const tagName = 'v1.0.0';
const remote = 'EvilDevRu/grigdesk-dsh';
const npmPackage = '@grigdesk/dsh';
const npmLatest = `/${encodeURIComponent(npmPackage)}/latest`;
const githubLatest = `/repos/${remote}/releases/latest`;
const githubTag = `/repos/${remote}/releases/tags/${tagName}`;
const manifestPath = `/${remote}/releases/download/${tagName}/manifest.json`;
const hostContract = decodeDeepSeekHostContract(JSON.parse(await fs.readFile(
  path.join(repository, 'server/deepseek-host-contract.json'), 'utf8',
)));

interface RemoteState {
  assetFile: string;
  release: Record<string, unknown>;
  manifest: Record<string, unknown>;
  sidecar: string;
  bytes: Buffer;
  truncated?: boolean;
  assetResponse?: (response: http.ServerResponse) => void;
  requests: string[];
  npm: { name: string; version: string } | null;
}

/**
 * Loopback-двойники npm и GitHub отдают метаданные, manifest, sidecar и ELF с одного порта.
 * Каждый ответ собирается тестом, поэтому отказы воспроизводятся без внешней сети.
 */
async function startRemote(t: TestContext, state: RemoteState): Promise<string> {
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://loopback');

    state.requests.push(url.pathname);

    if (url.pathname === npmLatest && state.npm) {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify(state.npm));

      return;
    }

    if (url.pathname === githubLatest
      || url.pathname === `/repos/${remote}/releases/tags/${state.release.tag_name}`) {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify(state.release));

      return;
    }

    // Тег в пути загрузки не влияет на выбор актива: двойник отвечает любому тегу релиза.
    const prefix = new RegExp(`^/${remote}/releases/download/[^/]+/([^/]+)$`);
    const file = prefix.exec(url.pathname)?.[1] ?? '';

    if (file === 'manifest.json') {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify(state.manifest));
    } else if (file === `${state.assetFile}.sha256`) {
      response.end(state.sidecar);
    } else if (file === state.assetFile) {
      response.setHeader('content-length', String(state.bytes.length));
      if (state.assetResponse) {
        state.assetResponse(response);
      } else {
        response.end(state.truncated ? state.bytes.subarray(0, state.bytes.length - 1) : state.bytes);
      }
    } else {
      response.statusCode = 404;
      response.end('not found');
    }
  });

  server.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const address = server.address() as { port: number };

  return `http://127.0.0.1:${address.port}`;
}

/**
 * Согласованный релиз: manifest, sidecar и байты одного ELF; host-контракт GrigDesk без
 * изменений. Переопределения позволяют сломать ровно один источник до запуска потребителя.
 */
async function fixture(
  t: TestContext,
  overrides: Partial<RemoteState> = {},
  assetPrefix: 'deepseek' | 'dsh' = 'deepseek',
): Promise<{
  state: RemoteState;
  origin: string;
  stagingDir: string;
}> {
  const bytes = Buffer.alloc(96 * 1024, 7);
  const digest = sha256(bytes);
  const file = `${assetPrefix}-linux-x64`;
  const asset = {
    file,
    platform: 'linux',
    arch: 'x64',
    sha256: digest,
    size: bytes.length,
    packageId: 'a'.repeat(64),
    buildId: 'b'.repeat(64),
    binaryVersion: '1.0.0',
    upstreamVersion: '0.2.3-alpha.2',
    workerNode: {
      version: '24.22.3',
      abi: '137',
    },
    capabilities: {
      web: true,
      acp: true,
      settingsWeb: true,
      settingsAcp: true,
    },
    glm: {
      profileRevision: hostContract.glm.profileRevision,
      policyRevision: hostContract.glm.policyRevision,
      admission: ['api', 'coding-plan'],
    },
  };
  const other = {
    ...asset,
    file: `${assetPrefix}-darwin-arm64`,
    platform: 'darwin',
    arch: 'arm64',
  };
  const url = (name: string) => `https://github.com/${remote}/releases/download/${tagName}/${name}`;
  const defaults: RemoteState = {
    assetFile: file,
    bytes,
    sidecar: `${digest}  ${file}\n`,
    manifest: {
      format: 1,
      tag: tagName,
      createdAt: '2026-11-27T00:00:00.000Z',
      minServerVersion: null,
      hostContract,
      assets: [asset, other],
    },
    release: {
      tag_name: tagName,
      prerelease: false,
      assets: ['manifest.json', file, `${file}.sha256`, other.file].map((name) => ({
        name,
        size: name === file ? bytes.length : 100,
        browser_download_url: url(name),
      })),
    },
    requests: [],
    npm: { name: npmPackage, version: tagName.slice(1) },
  };
  // Переопределения manifest и release сливаются с defaults по верхнему уровню ключей.
  const state: RemoteState = {
    ...defaults,
    ...overrides,
    manifest: {
      ...defaults.manifest,
      ...overrides.manifest,
    },
    release: {
      ...defaults.release,
      ...overrides.release,
    },
  };
  const origin = await startRemote(t, state);
  const stagingDir = await fs.mkdtemp(path.join(os.tmpdir(), 'deepseek-release-'));

  t.after(() => fs.rm(stagingDir, {
    recursive: true,
    force: true,
  }));

  // Ссылки API указывают на github.com только по виду; запросы уходят на loopback-двойник.
  const rewrite = () => {
    const assets = (state.release.assets as Array<{ browser_download_url: string }>);

    for (const entry of assets) {
      entry.browser_download_url = entry.browser_download_url.replace('https://github.com', origin);
    }
  };

  rewrite();

  return {
    state,
    origin,
    stagingDir,
  };
}

/**
 * Запрос источника с параметрами loopback-двойника и без внешней сети.
 */
function source(
  box: Awaited<ReturnType<typeof fixture>>,
  extra: Partial<Parameters<typeof fetchDeepSeekRelease>[0]> = {},
) {
  return fetchDeepSeekRelease({
    apiBase: box.origin,
    npmRegistry: box.origin,
    downloadOrigin: `${box.origin}/`,
    hostContract,
    serverVersion: '0.2.0',
    stagingDir: box.stagingDir,
    platform: 'linux',
    arch: 'x64',
    ...extra,
  });
}

/**
 * После любого исхода в каталоге target не остаётся приватных staging загрузки.
 */
async function assertNoStaging(box: Awaited<ReturnType<typeof fixture>>): Promise<void> {
  const staging = (await fs.readdir(box.stagingDir))
    .filter((name) => name.startsWith('.deepseek-download-'));

  assert.deepEqual(staging, []);
}

test('npm latest: manifest, sidecar и ELF согласованы, staging приватный', async (t) => {
  const box = await fixture(t);
  const download = await source(box);

  assert.deepEqual(await fs.readFile(download.file), box.state.bytes);
  assert.equal(download.asset.file, 'deepseek-linux-x64');
  assert.equal(download.manifest.tag, tagName);
  assert.equal(path.dirname(download.staging), box.stagingDir);
  assert.equal((await fs.stat(download.staging)).mode & 0o777, 0o700);
  assert.deepEqual(box.state.requests.slice(0, 3), [npmLatest, githubTag, manifestPath]);
  await download.cleanup();
  await assert.rejects(fs.access(download.staging), { code: 'ENOENT' });
});

test('скачивает новый артефакт dsh- и его контрольную сумму по манифесту', async (t) => {
  const box = await fixture(t, {}, 'dsh');
  const download = await source(box);

  try {
    assert.equal(download.asset.file, 'dsh-linux-x64');
    assert.deepEqual(await fs.readFile(download.file), box.state.bytes);
    assert.ok(box.state.requests.some((name) => name.endsWith('/dsh-linux-x64.sha256')));
  } finally {
    await download.cleanup();
  }
});

test('выпуск без допуска GLM отклоняется до запроса контрольной суммы и бинарника', async (t) => {
  const box = await fixture(t, {}, 'dsh');
  const manifest = decodeDeepSeekReleaseManifest(box.state.manifest);

  for (const asset of manifest.assets) {
    asset.glm.admission = ['api'];
  }

  box.state.manifest = manifest;
  await assert.rejects(source(box, { glmMode: 'coding-plan' }), { code: 'deepseek_glm_unadmitted' });
  assert.deepEqual(box.state.requests, [npmLatest, githubTag, manifestPath]);
  await assertNoStaging(box);

  const resolved = await resolveHarnessRelease({
    apiBase: box.origin,
    npmRegistry: box.origin,
    downloadOrigin: `${box.origin}/`,
    hostContract,
    serverVersion: '0.2.0',
    platform: 'linux',
    arch: 'x64',
  });

  box.state.requests.length = 0;
  await assert.rejects(source(box, { resolved, glmMode: 'coding-plan' }), { code: 'deepseek_glm_unadmitted' });
  assert.deepEqual(box.state.requests, []);

  const download = await source(box, { glmMode: 'api' });

  await download.cleanup();
});

test('явный тег читает releases/tags/<tag>; manifest чужого тега отвергается', async (t) => {
  const box = await fixture(t, {
    release: {
      tag_name: 'v1.0.0-rc.1',
      prerelease: true,
    },
  });

  // manifest остаётся стабильного тега: источник обязан заметить расхождение тегов.
  await assert.rejects(source(box, {
    tag: 'v1.0.0-rc.1',
  }), { code: 'deepseek_release_manifest_invalid' });
  assert.equal(box.state.requests[0], `/repos/${remote}/releases/tags/v1.0.0-rc.1`);
  await assertNoStaging(box);

  const consistent = await fixture(t, {
    release: {
      tag_name: 'v1.0.0-rc.1',
      prerelease: true,
    },
    manifest: {
      tag: 'v1.0.0-rc.1',
    },
  });
  const download = await source(consistent, {
    tag: 'v1.0.0-rc.1',
  });

  assert.equal(download.manifest.tag, 'v1.0.0-rc.1');
  assert.deepEqual(await fs.readFile(download.file), consistent.state.bytes);
  await download.cleanup();
});

test('sidecar, расходящийся с manifest, и повреждённые байты отвергаются до установки', async (t) => {
  const first = await fixture(t, {
    sidecar: `${'0'.repeat(64)}  deepseek-linux-x64\n`,
  });

  await assert.rejects(source(first), { code: 'deepseek_release_digest_mismatch' });
  await assertNoStaging(first);

  const bytes = Buffer.alloc(96 * 1024, 7);
  const second = await fixture(t, {
    bytes,
  });

  second.state.sidecar = `${sha256(bytes)}  deepseek-linux-x64\n`;
  (second.state.manifest.assets as Array<{ sha256: string }>)[0]!.sha256 = '1'.repeat(64);
  await assert.rejects(source(second), { code: 'deepseek_release_digest_mismatch' });
  await assertNoStaging(second);
});

test('переполнение и обрыв потока не оставляют частичный ELF', async (t) => {
  const bytes = Buffer.alloc(96 * 1024, 7);
  const overflow = await fixture(t, {
    bytes,
  });

  (overflow.state.manifest.assets as Array<{ size: number }>)[0]!.size = bytes.length - 1;
  (overflow.state.release.assets as Array<{ size: number }>)[1]!.size = bytes.length - 1;
  await assert.rejects(source(overflow), { code: 'deepseek_release_digest_mismatch' });
  await assertNoStaging(overflow);

  const truncated = await fixture(t, {
    truncated: true,
  });

  await assert.rejects(source(truncated));
  await assertNoStaging(truncated);
});

test('загрузка продолжается дольше таймаута, пока идут байты', async (t) => {
  const box = await fixture(t);
  const bytes = box.state.bytes;
  const chunkSize = bytes.length / 6;

  box.state.assetResponse = (response) => {
    let offset = chunkSize;

    response.write(bytes.subarray(0, offset));

    const timer = setInterval(() => {
      const chunk = bytes.subarray(offset, offset + chunkSize);

      offset += chunk.length;

      if (offset === bytes.length) {
        clearInterval(timer);
        response.end(chunk);
      } else {
        response.write(chunk);
      }
    }, 245);

    response.once('close', () => clearInterval(timer));
  };

  const samples: Array<{ received: number; total: number }> = [];
  const download = await source(box, {
    downloadIdleTimeoutMs: 700,
    async onDownloadProgress(received, total) {
      samples.push({ received, total });
    },
  });

  try {
    assert.deepEqual(await fs.readFile(download.file), bytes);
    assert.deepEqual(samples[0], { received: 0, total: bytes.length });
    assert.ok(samples.length >= 3);
    assert.ok(samples[1]!.received > 0 && samples[1]!.received < bytes.length);
    assert.ok(samples[2]!.received > samples[1]!.received && samples[2]!.received <= bytes.length);
    assert.ok(samples.every(({ total }) => total === bytes.length));
  } finally {
    await download.cleanup();
  }
});

test('зависание до заголовков и в теле возвращает причину таймаута и очищает staging', async (t) => {
  for (const sendChunk of [false, true]) {
    await t.test(sendChunk ? 'после первого чанка' : 'до заголовков', async (scenario) => {
      const box = await fixture(scenario);

      box.state.assetResponse = (response) => {
        if (sendChunk) {
          response.write(box.state.bytes.subarray(0, 1));
        }
      };

      await assert.rejects(source(box, { downloadIdleTimeoutMs: 100 }), {
        code: 'deepseek_release_download_timeout',
      });
      await assertNoStaging(box);
    });
  }
});

test('отмена операции сохраняет свою причину и очищает staging', async (t) => {
  const box = await fixture(t);
  const controller = new AbortController();
  const reason = new Error('Остановка сервера');

  box.state.assetResponse = (response) => {
    response.write(box.state.bytes.subarray(0, 1));
    setImmediate(() => controller.abort(reason));
  };

  await assert.rejects(source(box, { signal: controller.signal }), reason);
  await assertNoStaging(box);
});

test('чужая платформа, host-контракт и minServerVersion отвергаются до загрузки ELF', async (t) => {
  const box = await fixture(t, {
    manifest: {
      minServerVersion: '0.2.0',
    },
  });

  await assert.rejects(source(box, {
    platform: 'win32',
    arch: 'x64',
  }), { code: 'deepseek_release_asset_missing' });
  assert.equal(box.state.requests.some((name) => name.endsWith('/deepseek-linux-x64')), false);

  await assert.rejects(source(box, {
    serverVersion: '0.1.0',
  }), { code: 'deepseek_release_server_too_old' });
  await assert.rejects(source(box, {
    hostContract: {
      ...hostContract,
      glm: {
        ...hostContract.glm,
        policyRevision: 'grigdesk-glm-policy-v4',
      },
    },
  }), { code: 'deepseek_release_host_contract_mismatch' });
  await assertNoStaging(box);
});

test('minServerVersion=null не задаёт минимума; сравнение передаёт вызывающий', async (t) => {
  const box = await fixture(t);
  let compared = 0;
  const compare = (left: string, right: string) => {
    compared += 1;

    return compareSemVer(left, right);
  };
  const download = await source(box, { compare });

  assert.equal(compared, 0, 'Без минимума semver не сравнивается');
  await download.cleanup();

  const strict = await fixture(t, {
    manifest: {
      minServerVersion: '0.2.0',
    },
  });
  const accepted = await source(strict, { compare });

  assert.equal(compared, 1);
  await accepted.cleanup();
});

test('ссылка загрузки вне github.com того же репозитория отвергается без запроса', async (t) => {
  const box = await fixture(t);
  const assets = box.state.release.assets as Array<{ name: string; browser_download_url: string }>;

  assets.find((entry) => entry.name === 'manifest.json')!.browser_download_url
    = 'https://evil.example/manifest.json';
  await assert.rejects(source(box), { code: 'deepseek_release_url_invalid' });
  assert.deepEqual(box.state.requests, [npmLatest, githubTag]);
  await assertNoStaging(box);
});

test('sidecar: форма dsh и голый sha256 принимаются, чужое имя и второй sha256 — нет', () => {
  const digest = 'a'.repeat(64);

  assert.equal(parseDeepSeekSha256Sidecar(`${digest}  deepseek-linux-x64\n`, 'deepseek-linux-x64'), digest);
  assert.equal(parseDeepSeekSha256Sidecar(`${digest} *deepseek-linux-x64`, 'deepseek-linux-x64'), digest);
  assert.equal(parseDeepSeekSha256Sidecar(digest, 'deepseek-linux-x64'), digest);
  assert.throws(() => parseDeepSeekSha256Sidecar(`${digest}  deepseek-darwin-arm64`, 'deepseek-linux-x64'), {
    code: 'deepseek_release_sha256_invalid',
  });
  assert.throws(() => parseDeepSeekSha256Sidecar(`${digest}\n${digest}`, 'deepseek-linux-x64'), {
    code: 'deepseek_release_sha256_invalid',
  });
  assert.throws(() => parseDeepSeekSha256Sidecar(`${digest.toUpperCase()}  x`, 'x'), {
    code: 'deepseek_release_sha256_invalid',
  });
});

test('manifest: посторонние формы отвергаются декодером до сети', async () => {
  const base = JSON.parse(JSON.stringify({
    format: 1,
    tag: tagName,
    createdAt: 'x',
    minServerVersion: null,
    hostContract,
    assets: [{
      file: 'deepseek-linux-x64',
      platform: 'linux',
      arch: 'x64',
      sha256: 'a'.repeat(64),
      size: 10,
      packageId: 'a'.repeat(64),
      buildId: 'b'.repeat(64),
      binaryVersion: '1.0.0',
      upstreamVersion: 'u',
      workerNode: {
        version: '24.22.3',
        abi: '137',
      },
      capabilities: {
        web: true,
        acp: true,
        settingsWeb: true,
        settingsAcp: true,
      },
      glm: {
        profileRevision: 'p',
        policyRevision: 'q',
        admission: ['api'],
      },
    }],
  }));

  const asset = base.assets[0];
  const broken = [
    { ...base, format: 2 },
    { ...base, assets: [] },
    { ...base, hostContract: { ...hostContract, glm: { ...hostContract.glm, mode: 'team' } } },
    { ...base, minServerVersion: 7 },
    { ...base, assets: [{ ...asset, size: -1 }] },
    { ...base, assets: [{ ...asset, sha256: 'zz' }] },
    { ...base, assets: [{ ...asset, glm: { ...asset.glm, admission: ['other'] } }] },
  ];

  assert.equal(decodeDeepSeekReleaseManifest(base).assets.length, 1);

  for (const item of broken) {
    assert.throws(() => decodeDeepSeekReleaseManifest(item), { code: 'deepseek_release_manifest_invalid' });
  }

  assert.throws(() => assertDeepSeekReleaseMinServerVersion('1.0.0', '0.2.0', compareSemVer), {
    code: 'deepseek_release_server_too_old',
  });
  assert.equal(LATEST_RELEASE, 'latest');
});

test('CI-шаг: fetchDeepSeekRelease публикует ELF с manifest и sidecar, staging убран', async (t) => {
  const box = await fixture(t);
  const outDir = await fs.mkdtemp(path.join(os.tmpdir(), 'deepseek-ci-release-'));

  t.after(() => fs.rm(outDir, {
    recursive: true,
    force: true,
  }));

  const result = await run(process.execPath, [
    path.join(repository, 'server/scripts/fetchDeepSeekRelease.mts'),
    '--tag', tagName, '--out-dir', outDir, '--server-version', '0.2.0',
    '--api-base', box.origin, '--download-origin', `${box.origin}/`,
  ], {
    cwd: repository,
    env: {
      PATH: process.env.PATH,
    },
  });
  const summary = JSON.parse(result.stdout);

  assert.equal(summary.file, path.join(outDir, 'deepseek'));
  assert.equal(summary.tag, tagName);
  assert.equal(summary.asset, 'deepseek-linux-x64');
  assert.equal(summary.binaryVersion, '1.0.0');
  assert.deepEqual(await fs.readFile(summary.file), box.state.bytes);
  assert.equal(JSON.parse(await fs.readFile(path.join(outDir, 'manifest.json'), 'utf8')).tag, tagName);
  assert.match(await fs.readFile(path.join(outDir, 'deepseek-linux-x64.sha256'), 'utf8'),
    /^[a-f0-9]{64}  deepseek-linux-x64\n$/u);
  assert.deepEqual((await fs.readdir(outDir)).sort(),
    ['deepseek', 'deepseek-linux-x64.sha256', 'manifest.json']);
  await assert.rejects(run(process.execPath, [
    path.join(repository, 'server/scripts/fetchDeepSeekRelease.mts'),
    '--tag', 'latest', '--out-dir', outDir, '--api-base', box.origin,
  ], {
    cwd: repository,
  }), {
    code: 2,
  });
});

test('CLI: --release без target, вместе с --binary, неполная пара platform/arch — код 2', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'deepseek-install-cli-'));

  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const host = path.join(repository, 'server/deepseek-host-contract.json');
  const target = path.join(root, 'deepseek');
  const releases = path.join(root, 'releases');

  for (const args of [
    ['--release', 'latest', '--host-contract', host],
    ['--release', 'latest', '--binary', target, '--target', target, '--host-contract', host],
    ['--release', 'latest', '--target', target, '--host-contract', host, '--releases-dir', releases,
      '--platform', 'linux'],
    ['--release', 'latest', '--target', target, '--host-contract', host, '--glm-mode', 'bogus'],
    ['--target', target, '--host-contract', host],
  ]) {
    await assert.rejects(run(process.execPath, [cli, ...args]), { code: 2 });
  }

  assert.deepEqual(await fs.readdir(root), []);
});

test('GitHub-only версия не становится кандидатом для обычной установки', async (t) => {
  const box = await fixture(t, { npm: { name: npmPackage, version: '0.9.0' } });

  await assert.rejects(source(box), /GitHub: HTTP 404/u);
  assert.deepEqual(box.state.requests, [npmLatest, `/repos/${remote}/releases/tags/v0.9.0`]);
  await assertNoStaging(box);
});

test('отказ npm останавливает latest, явный тег по-прежнему доступен', async (t) => {
  const box = await fixture(t, { npm: null });

  await assert.rejects(source(box), /Реестр npm: HTTP 404/u);
  assert.deepEqual(box.state.requests, [npmLatest]);

  const download = await source(box, { tag: tagName });

  assert.equal(download.manifest.tag, tagName);
  assert.equal(box.state.requests[1], githubTag);
  await download.cleanup();
});

test('смена npm latest после подтверждения требует повторного выбора версии', async (t) => {
  const box = await fixture(t);

  await assert.rejects(source(box, { expectedTag: 'v0.9.0' }), { code: 'preparation_changed' });
  assert.deepEqual(box.state.requests, [npmLatest]);
  await assertNoStaging(box);
});

test('npm latest отклоняет предварительный номер и несовпадение номера бинарника', async (t) => {
  const box = await fixture(t, { npm: { name: npmPackage, version: '1.0.0-rc.1' } });

  await assert.rejects(source(box), { code: 'deepseek_release_invalid' });
  assert.deepEqual(box.state.requests, [npmLatest]);

  box.state.npm = { name: npmPackage, version: tagName.slice(1) };
  box.state.requests.length = 0;

  const manifest = decodeDeepSeekReleaseManifest(box.state.manifest);

  manifest.assets[0]!.binaryVersion = '1.0.1';
  box.state.manifest = manifest;

  await assert.rejects(source(box), { code: 'deepseek_release_manifest_invalid' });
  assert.deepEqual(box.state.requests, [npmLatest, githubTag, manifestPath]);
});
