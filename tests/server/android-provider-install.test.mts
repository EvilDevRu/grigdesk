import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';

import { androidDistribution } from '../../server/src/lib/providerInstall/androidDistribution.ts';
import {
  androidStore,
  decodeAndroidRelease,
  localAndroidRelease,
  rememberAndroidRelease,
  requestAndroidPackage,
  stageAndroidRelease,
} from '../../server/src/lib/providerInstall/androidPackages.ts';

const body = 'android-package-test';
const release = {
  version: '0.2.8',
  size: Buffer.byteLength(body),
  sha256: createHash('sha256').update(body).digest('hex'),
};
const manifest = {
  format: 1,
  module: 'dsh',
  abi: 'arm64-v8a',
  ...release,
};
const signal = new AbortController().signal;
const unavailable = { code: 'android_package_unavailable' };

/**
 * Каждая проверка создаёт свои файлы команд и копии APK. Сервер не должен
 * читать HOME машины или принимать в качестве пути данные из индекса.
 */
async function fixture(t: TestContext) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'android-install-'));
  const directory = await androidStore(home);
  const target = path.join(home, 'native-tools/deepseek');

  t.after(() => fs.rm(home, { recursive: true, force: true }));
  await fs.mkdir(path.dirname(target));

  const environment = {
    home,
    env: { GRIGDESK_ANDROID_INSTALL_SOCKET: 'grigdesk-' + randomUUID() },
    scratch: directory,
    activeBindings: [],
    roots: {
      dataHome: home,
      installationRoot: home,
      runtimeRoot: home,
    },
  };

  return {
    home,
    directory,
    target,
    environment,
  };
}

test('Android принимает только свой модуль, ABI, точную версию, длину и SHA-256', () => {
  const extra = {
    ...manifest,
    url: 'https://other.invalid/',
    file: '/ignored',
  };

  assert.deepEqual(decodeAndroidRelease('dsh', JSON.stringify(extra)), release);
  assert.throws(() => decodeAndroidRelease('codex', JSON.stringify(manifest)), unavailable);
  assert.throws(() => decodeAndroidRelease('dsh', '{'), unavailable);
  assert.throws(() => decodeAndroidRelease('dsh', ' '.repeat(4097)), unavailable);

  for (const invalid of [
    { format: 2 },
    { abi: 'x86_64' },
    { version: '../0.2.8' },
    { version: '0.02.8' },
    { size: 0 },
    { size: 512 * 1024 * 1024 + 1 },
    { sha256: 'x'.repeat(64) },
  ]) {
    const data = JSON.stringify({ ...manifest, ...invalid });

    assert.throws(() => decodeAndroidRelease('dsh', data), unavailable);
  }
});

test('неполный или повреждённый архив не остаётся в каталоге установщика', async (t) => {
  const { directory } = await fixture(t);

  for (const content of [body + '!', body.slice(1), body.toUpperCase()]) {
    const download = async () => new Response(content);

    await assert.rejects(stageAndroidRelease(directory, 'dsh', release, signal, download), unavailable);
    assert.deepEqual(await fs.readdir(directory), []);
  }

  const abort = AbortSignal.abort();
  const download = async () => assert.fail('отменённая загрузка');

  await assert.rejects(stageAndroidRelease(directory, 'dsh', release, abort, download), {
    name: 'AbortError',
  });
});

test('закрытие HTTP после большого APK не прерывает запись и не использует диспетчер Undici',
  async (t) => {
    const { directory } = await fixture(t);
    const data = Buffer.alloc(3 * 1024 * 1024 + 19, 47);
    const artifact = {
      ...release,
      size: data.length,
      sha256: createHash('sha256').update(data).digest('hex'),
    };
    const requests: string[] = [];
    const server = createHttpServer((request, response) => {
      requests.push(request.url ?? '');
      response.setHeader('Connection', 'close');

      if (request.url === '/GrigDesk-DSH-arm64.json') {
        response.end(JSON.stringify({ ...manifest, ...artifact }));
      } else if (request.url === '/GrigDesk-DSH-0.2.8-arm64.apk') {
        response.end(data);
      } else {
        response.writeHead(302, { location: '/GrigDesk-DSH-arm64.json' });
        response.end();
      }
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve());
    });
    t.after(() => {
      server.close();
    });

    const address = server.address();

    assert.ok(address && typeof address !== 'string');

    const source = new URL('../../server/src/lib/providerInstall/androidPackages.ts', import.meta.url);
    const previous = process.env.GRIGDESK_ANDROID_PROVIDER_BASE_URL;

    source.searchParams.set('test', randomUUID());
    process.env.GRIGDESK_ANDROID_PROVIDER_BASE_URL = 'http://127.0.0.1:' + address.port;
    t.after(() => {
      if (previous === undefined) {
        delete process.env.GRIGDESK_ANDROID_PROVIDER_BASE_URL;
      } else {
        process.env.GRIGDESK_ANDROID_PROVIDER_BASE_URL = previous;
      }
    });
    t.mock.method(globalThis, 'fetch', () => assert.fail('общий диспетчер'));

    const packages = await import(source.href);
    const latest = await packages.fetchAndroidRelease('dsh', signal);

    assert.deepEqual(latest, artifact);
    await packages.stageAndroidRelease(directory, 'dsh', latest, signal);
    assert.deepEqual(await fs.readFile(path.join(directory, artifact.sha256 + '.apk')), data);
    await assert.rejects(packages.fetchAndroidRelease('codex', signal), unavailable);
    assert.deepEqual(requests, [
      '/GrigDesk-DSH-arm64.json',
      '/GrigDesk-DSH-0.2.8-arm64.apk',
      '/GrigDesk-Codex-arm64.json',
    ]);
  });

test('Android фиксирует версию в плане и переустанавливает проверенный APK без сети', async (t) => {
  const { home, directory, target, environment } = await fixture(t);
  const events: string[] = [];
  let online = true;
  const adapter = androidDistribution('dsh', {
    home,
    arch: 'arm64',
    async latest() {
      assert.ok(online);
      events.push('latest');

      return release;
    },
    stage: (folder, id, artifact, abort) => stageAndroidRelease(folder, id, artifact, abort, async (url) => {
      assert.ok(online);
      assert.equal(new URL(String(url)).pathname.split('/').pop(), 'GrigDesk-DSH-0.2.8-arm64.apk');
      events.push('download');

      return new Response(body);
    }),
    /**
     * Системная служба заменяет ссылку в HOME только после согласия.
     * Вызов проверки программы должен следовать за этой заменой.
     */
    async request(socket, id, artifact) {
      assert.equal(socket, environment.env.GRIGDESK_ANDROID_INSTALL_SOCKET);
      assert.equal(id, 'dsh');
      assert.deepEqual(artifact, release);
      events.push('system');
      await fs.rm(target, { force: true });
      await fs.symlink('/android/libdeepseek.so', target);
    },
    async check(_id, _home, _signal, verify) {
      events.push(verify ? 'verify' : 'check');

      return release.version;
    },
  });
  const plan = await adapter.prepareDistribution({}, { action: 'install' }, environment);

  assert.deepEqual(events, ['latest']);
  assert.equal(plan.warnings[0]?.code, 'android_confirmation');
  assert.equal(plan.targetVersion, release.version);
  assert.equal(plan.target, target);
  assert.equal((await plan.run(signal, async () => {})).version, release.version);
  assert.deepEqual(events, ['latest', 'download', 'system', 'verify']);
  assert.deepEqual(await localAndroidRelease(directory, 'dsh'), release);
  assert.equal((await adapter.distributionActions({})).canUninstall, true);
  online = false;
  events.length = 0;

  const again = await adapter.prepareDistribution({}, { action: 'reinstall' }, environment);

  await again.run(signal, async () => {});
  assert.deepEqual(events, ['check', 'system', 'verify']);
  await fs.writeFile(path.join(directory, release.sha256 + '.apk'), body.toUpperCase());
  assert.equal(await localAndroidRelease(directory, 'dsh'), undefined);
});

test('проверяем ссылку перед Android, успешный системный ответ ещё не подтверждает запуск', async (t) => {
  const { home, target, directory, environment } = await fixture(t);
  let requested = false;
  const adapter = androidDistribution('dsh', {
    home,
    arch: 'arm64',
    latest: async () => release,
    stage: async () => {},
    async request() {
      requested = true;
    },
    check: async () => '0.2.7',
  });
  const plan = await adapter.prepareDistribution({}, { action: 'install' }, environment);

  await fs.symlink('/new/libdeepseek.so', target);
  await assert.rejects(plan.run(signal, async () => {}), { code: 'preparation_changed' });
  assert.equal(requested, false);

  const update = await adapter.prepareDistribution({}, { action: 'update' }, environment);

  await assert.rejects(update.run(signal, async () => {}), { code: 'android_package_probe_failed' });
  assert.equal(requested, true);
  assert.deepEqual(await fs.readdir(directory), []);
});

test('удаление запрашивает только свой пакет, не обращается в сеть и сохраняет проверенный APK',
  async (t) => {
    const { home, environment, directory } = await fixture(t);
    const target = path.join(home, 'native-tools/codex');

    await fs.symlink('/android/libcodex.so', target);
    await stageAndroidRelease(directory, 'codex', release, signal, async () => new Response(body));
    await rememberAndroidRelease(directory, 'codex', release);

    const adapter = androidDistribution('codex', {
      home,
      arch: 'arm64',
      latest: async () => assert.fail('неожиданный запрос версии'),
      check: async () => release.version,
      async request(_socket, id, artifact) {
        assert.equal(id, 'codex');
        assert.equal(artifact, null);
        await fs.unlink(target);
      },
    });
    const plan = await adapter.prepareDistribution({}, { action: 'uninstall' }, environment);

    await plan.run(signal, async () => {});
    assert.equal((await adapter.distributionActions({})).canUninstall, false);
    assert.deepEqual(await localAndroidRelease(directory, 'codex'), release);
  });

test('локальная служба получает только известное действие, версию и хеш', {
  skip: process.platform !== 'linux',
}, async (t) => {
  const socket = 'grigdesk-' + randomUUID();
  const commands: string[] = [];
  const server = createServer((client) => {
    client.once('data', (data) => {
      commands.push(data.toString('ascii'));
      client.end(commands.length === 1 ? 'ok\n' : 'cancelled\n');
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen('\0' + socket, () => resolve());
  });
  t.after(() => {
    server.close();
  });
  assert.throws(() => requestAndroidPackage('/other', 'codex', null, signal), {
    code: 'android_service_unavailable',
  });
  await requestAndroidPackage(socket, 'dsh', release, signal);
  await assert.rejects(requestAndroidPackage(socket, 'codex', null, signal), {
    code: 'android_package_cancelled',
  });
  assert.deepEqual(commands, ['install dsh 0.2.8 ' + release.sha256 + '\n', 'remove codex\n']);
});
