// Сжатие HTTP-ответов: код выбирается по Accept-Encoding, порог и Vary соблюдаются,
// тумблер общих настроек переключает сжатие сразу — без пересборки маршрутов и рестарта.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import zlib from 'node:zlib';
import httpCompressionPlugin from '../../server/src/plugins/httpCompression.ts';
import settingsModule from '../../server/src/modules/settings/index.ts';
import { PrefsStore } from '../../server/src/lib/prefsStore.ts';

const Fastify = createRequire(new URL('../../server/package.json', import.meta.url))('fastify');

// Ответ заведомо больше порога в 1 КиБ: сжатие имеет смысл только с такого размера.
const LARGE = JSON.stringify({ text: 'привет '.repeat(2000) });
const GZIP = { 'accept-encoding': 'gzip' };

/**
 * Приложение с плагином сжатия и двумя маршрутами: большим (заведомо выше порога)
 * и маленьким. С prefs подключается и модуль настроек — путь тумблера из UI.
 */
async function fixture(t, { enabled = true, prefs = null, register = () => {} } = {}) {
  const app = Fastify({ logger: false });

  await app.register(httpCompressionPlugin, {
    enabled: prefs ? prefs.read().httpCompression !== false : enabled,
  });

  if (prefs) {
    await app.register(settingsModule, {
      prefs,
      factoryDebug: {},
      modelJobs: null,
    });
  }

  app.get('/api/large', () => LARGE);
  app.get('/api/small', () => ({ ok: true }));
  register(app);
  await app.ready();
  t.after(() => app.close());

  return app;
}

/**
 * Ответ собирается в исходную строку: один заголовок кода ничего не доказывает,
 * а inject отдаёт payload уже сжатыми байтами.
 */
function decoded(response, inflate) {
  return inflate(response.rawPayload).toString('utf8');
}

test('включено: клиент получает первый понятный ему код из zstd → br → gzip → deflate', async (t) => {
  const app = await fixture(t);

  const cases = [
    ['zstd, br, gzip, deflate', 'zstd', (buffer) => zlib.zstdDecompressSync(buffer)],
    ['br, gzip', 'br', (buffer) => zlib.brotliDecompressSync(buffer)],
    ['gzip', 'gzip', (buffer) => zlib.gunzipSync(buffer)],
    ['x-gzip', 'gzip', (buffer) => zlib.gunzipSync(buffer)],
    ['deflate', 'deflate', (buffer) => zlib.inflateSync(buffer)],
    ['*', 'gzip', (buffer) => zlib.gunzipSync(buffer)],
    ['zstd;q=0, br;q=0.2, gzip;q=0.8', 'gzip', (buffer) => zlib.gunzipSync(buffer)],
  ];

  for (const [accept, encoding, inflate] of cases) {
    const response = await app.inject({ url: '/api/large', headers: { 'accept-encoding': accept } });

    assert.equal(response.headers['content-encoding'], encoding, accept);
    assert.equal(response.headers.vary, 'accept-encoding, x-no-compression', accept);
    assert.ok(response.rawPayload.length < Buffer.byteLength(LARGE), `${accept}: ответ меньше исходника`);
    assert.equal(decoded(response, inflate), LARGE, accept);
  }
});

test('без Accept-Encoding, ниже порога и с собственным x-no-compression ответ идёт как есть', async (t) => {
  const app = await fixture(t);

  const plain = await app.inject('/api/large');

  assert.equal(plain.headers['content-encoding'], undefined);
  assert.equal(plain.headers.vary, 'accept-encoding, x-no-compression');
  assert.equal(plain.payload, LARGE);

  const small = await app.inject({ url: '/api/small', headers: GZIP });

  assert.equal(small.headers['content-encoding'], undefined);
  assert.deepEqual(small.json(), { ok: true });

  const optOut = await app.inject({
    url: '/api/large',
    headers: { ...GZIP, 'x-no-compression': '1' },
  });

  assert.equal(optOut.headers['content-encoding'], undefined);
  assert.equal(optOut.payload, LARGE);
});

test('явный запрет gzip и предпочтение identity учитываются при выборе кодирования', async (t) => {
  const app = await fixture(t);

  for (const value of ['gzip;q=0, *', 'identity, gzip;q=0.5']) {
    const headers = { 'accept-encoding': value };
    const response = await app.inject({ url: '/api/large', headers });

    assert.equal(response.headers['content-encoding'], undefined, value);
    assert.equal(response.payload, LARGE, value);
  }
});

test('кэш различает варианты сжатия и сохраняет заголовки выбора представления', async (t) => {
  const app = await fixture(t, {
    register(app) {
      app.get('/api/cached', (_request, reply) => reply
        .header('Vary', 'Accept, Origin, Accept-Encoding')
        .header('Cache-Control', 'private, max-age=60')
        .send(LARGE));
    },
  });

  const variants = [{}, GZIP, { ...GZIP, 'x-no-compression': '1' }];

  for (const headers of variants) {
    const response = await app.inject({ url: '/api/cached', headers });

    assert.equal(response.headers.vary, 'Accept, Origin, Accept-Encoding, x-no-compression');
  }
});

test('формат файлов, диапазонов, SSE и ответов с no-transform сохраняется', async (t) => {
  const archive = zlib.gzipSync(Buffer.from(LARGE));
  const source = Buffer.concat([archive, Buffer.alloc(2048)]);
  const app = await fixture(t, {
    register(app) {
      app.get('/api/bytes', (_request, reply) => reply.type('application/octet-stream').send(source));
      app.get('/api/ranges', (_request, reply) => reply
        .type('text/plain').header('Accept-Ranges', 'bytes').send(Readable.from([LARGE])));
      app.get('/api/partial', (_request, reply) => reply.code(206)
        .type('text/plain').header('Content-Range', 'bytes 0-2047/4096').send('x'.repeat(2048)));
      app.get('/api/sse', (_request, reply) => reply.type('text/event-stream').send(LARGE));
      app.get('/api/no-transform', (_request, reply) => reply
        .header('Cache-Control', 'no-transform').send(LARGE));
    },
  });
  const headers = { 'accept-encoding': 'br' };
  const binary = await app.inject({ url: '/api/bytes', headers });

  assert.equal(binary.headers['content-encoding'], undefined);
  assert.deepEqual(binary.rawPayload, source);

  const partial = await app.inject({ url: '/api/partial', headers });

  assert.equal(partial.statusCode, 206);
  assert.equal(partial.headers['content-range'], 'bytes 0-2047/4096');
  assert.equal(partial.headers['content-encoding'], undefined);
  assert.equal(partial.payload, 'x'.repeat(2048));

  for (const url of ['/api/ranges', '/api/sse', '/api/no-transform']) {
    const response = await app.inject({ url, headers });

    assert.equal(response.headers['content-encoding'], undefined, url);
    assert.equal(response.payload, LARGE, url);
  }
});

test('сжатие ответов не меняет входящие двоичные тела', async (t) => {
  const bytes = zlib.gzipSync(Buffer.from(LARGE));
  const app = await fixture(t, {
    register(app) {
      app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, (_request, body, done) => {
        done(null, body);
      });
      app.post('/api/upload', (request) => ({ size: request.body.length }));
    },
  });
  const response = await app.inject({
    method: 'POST',
    url: '/api/upload',
    headers: { 'content-encoding': 'gzip', 'content-type': 'application/octet-stream' },
    payload: bytes,
  });

  assert.equal(response.statusCode, 200);
  assert.equal(response.json().size, bytes.length);
});

test('тумблер действует сразу в обе стороны: хуки не пересобираются, меняется только флаг', async (t) => {
  const app = await fixture(t, { enabled: false });

  assert.equal(app.httpCompression.isEnabled(), false);

  let response = await app.inject({ url: '/api/large', headers: GZIP });

  assert.equal(response.headers['content-encoding'], undefined, 'выключенное сжатие не трогает ответ');

  app.httpCompression.setEnabled(true);
  response = await app.inject({ url: '/api/large', headers: GZIP });

  assert.equal(response.headers['content-encoding'], 'gzip', 'после включения тот же маршрут сжат');

  app.httpCompression.setEnabled(false);
  response = await app.inject({ url: '/api/large', headers: GZIP });

  assert.equal(response.headers['content-encoding'], undefined, 'после выключения маршрут снова не сжат');
});

test('долгий запрос использует значение тумблера на момент отправки ответа', async (t) => {
  for (const enabled of [true, false]) {
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    const app = await fixture(t, {
      enabled,
      register(app) {
        app.get('/api/delayed', async () => {
          entered.resolve();
          await release.promise;

          return LARGE;
        });
      },
    });
    const waiting = Promise.resolve(app.inject({ url: '/api/delayed', headers: GZIP }));

    await entered.promise;
    app.httpCompression.setEnabled(!enabled);
    release.resolve();

    const response = await waiting;

    assert.equal(response.headers['content-encoding'], enabled ? undefined : 'gzip');
  }
});

test('настройка из UI: POST /api/settings/prefs хранит тумблер и применяет его до ответа', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'grigdesk-http-compression-'));
  const prefsPath = path.join(dir, 'prefs.json');
  const prefs = new PrefsStore({ prefsPath });

  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  prefs.write({ pluginSettings: { fixture: { text: LARGE } } });

  const app = await fixture(t, { prefs });

  let response = await app.inject({ url: '/api/large', headers: GZIP });

  assert.equal(response.headers['content-encoding'], 'gzip',
    'без записи в prefs сжатие включено по умолчанию');

  const off = await app.inject({
    method: 'POST',
    url: '/api/settings/prefs',
    payload: { httpCompression: false },
    headers: GZIP,
  });

  assert.equal(off.statusCode, 200);
  assert.equal(off.json().httpCompression, false);
  assert.ok(off.rawPayload.length > 1024, 'ответ проверяется на размере выше порога');
  assert.equal(off.headers['content-encoding'], undefined, 'ответ самого запроса выключения уже не сжат');
  assert.equal(new PrefsStore({ prefsPath }).read().httpCompression, false, 'выбор переживает перезапуск');

  response = await app.inject({ url: '/api/large', headers: GZIP });

  assert.equal(response.headers['content-encoding'], undefined);

  const invalid = await app.inject({
    method: 'POST',
    url: '/api/settings/prefs',
    payload: { httpCompression: 'off' },
  });

  assert.equal(invalid.statusCode, 400);
  assert.equal(invalid.json().error, 'bad_preference');
  assert.equal(prefs.read().httpCompression, false, 'отказ не меняет сохранённое значение');

  const on = await app.inject({
    method: 'POST',
    url: '/api/settings/prefs',
    payload: { httpCompression: true },
    headers: GZIP,
  });

  assert.equal(on.statusCode, 200);
  assert.equal(on.headers['content-encoding'], 'gzip');
  assert.equal(JSON.parse(decoded(on, zlib.gunzipSync)).httpCompression, true);
  response = await app.inject({ url: '/api/large', headers: GZIP });

  assert.equal(response.headers['content-encoding'], 'gzip');
});
