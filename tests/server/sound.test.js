import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

import { createPackageEngines } from '../../server/src/lib/showcase/voice/packageEngine.ts';
import { decoderEnv, inspectWave } from '../../server/src/lib/sound/audio.ts';
import { voiceConnection } from '../../server/src/lib/sound/connection.ts';
import { createSoundService } from '../../server/src/lib/sound/service.ts';
import { voiceCatalog } from '../../server/src/lib/sound/voices.ts';
import showcase from '../../server/src/modules/showcase/index.ts';
import sound from '../../server/src/modules/sound/index.ts';
import { recordedFixture, settleBuild } from './helpers/showcaseRecorded.js';
import { createFakeShowcaseVoice } from './helpers/showcaseVoice.js';

const requireServer = createRequire(new URL('../../server/package.json', import.meta.url));
const Fastify = requireServer('fastify');
const take = 'a'.repeat(32);
const base = '/api/sound/takes/' + take;
const speech = {
  engine: 'qwen-token',
  voice: 'longanlufeng',
  language: 'en',
  text: 'Start recording.',
  pace: 'slow',
  instruction: 'Calm and clear.',
};

/**
 * Оба маршрута работают с обычной сессией в пределах Fastify. Тестовый CLI
 * действительно запускается, но пишет локальный PCM и не имеет облачных ключей.
 */
async function fixture(t, film) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sound-test-'));
  const cli = await createFakeShowcaseVoice(root, {
    ready: ['qwen-token', 'qwen-studio', 'silero'],
  });
  const options = {
    directory: path.join(root, 'takes'),
    engines: createPackageEngines({
      voiceBin: cli.voiceBin,
      voiceDir: cli.voiceDataDir,
      cloudEnv: cli.voiceCloudEnv,
    }),
    preferred: () => 'qwen-token',
  };
  const app = Fastify();
  const disabled = new Set();
  const service = createSoundService(options);

  app.decorate('pluginEnabled', (id) => !disabled.has(id));
  app.addHook('onRequest', async (request) => {
    request.authKind = request.headers.as ?? 'session';
  });

  await app.register(requireServer('@fastify/multipart'));
  await app.register(sound, { service });

  if (film) {
    await app.register(showcase, {
      service: film.service,
      sound: service,
    });
  }

  t.after(async () => {
    await app.close();
    await rm(root, {
      recursive: true,
      force: true,
    });
  });

  function post(url, payload, as = 'session') {
    return app.inject({
      method: 'POST',
      url,
      payload,
      headers: { as },
    });
  }

  return {
    app,
    root,
    service,
    options,
    cli,
    post,
    disabled,
  };
}

test('ключ чата передаётся только в явно подключённый профиль voice', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sound-profile-'));
  const env = process.env;

  t.after(async () => {
    process.env = env;
    await rm(root, {
      recursive: true,
      force: true,
    });
  });

  process.env = {
    GRIGDESK_QWEN_SERVICE: 'qwencloud-token',
    DASHSCOPE_API_KEY: 'test-subscription',
    QWEN_CODE_SYSTEM_DEFAULTS_PATH: path.join(root, 'defaults'),
    QWEN_CODE_SYSTEM_SETTINGS_PATH: path.join(root, 'system'),
  };

  const profile = voiceConnection({
    qwenHome: root,
    rootDir: root,
  });

  assert.equal(profile.preferred(), 'qwen-token');
  assert.deepEqual(profile.cloudEnv('qwencloud-token'), { DASHSCOPE_API_KEY: 'test-subscription' });
  assert.deepEqual(profile.cloudEnv('model-studio'), {});

  for (const service of ['coding-intl', 'dashscope-us', 'openrouter', 'custom']) {
    process.env.GRIGDESK_QWEN_SERVICE = service;
    assert.deepEqual(profile.cloudEnv('qwencloud-token'), {});
    assert.deepEqual(profile.cloudEnv('model-studio'), {});
  }

  process.env.GRIGDESK_QWEN_SERVICE = 'dashscope-intl';
  assert.deepEqual(profile.cloudEnv('model-studio'), { DASHSCOPE_API_KEY: 'test-subscription' });
  process.env.TOKEN_PLAN_API_KEY = 'test-dedicated';
  assert.equal(profile.preferred(), 'qwen-token');
  process.env.GRIGDESK_VOICE_QWEN_SERVICE = 'model-studio';
  assert.equal(profile.preferred(), 'qwen-studio');
  delete process.env.GRIGDESK_VOICE_QWEN_SERVICE;
  await writeFile(path.join(root, 'settings.json'), '{"modelProviders": {}}');
  assert.deepEqual(profile.cloudEnv('model-studio'), {});
  assert.deepEqual(profile.cloudEnv('qwencloud-token'), { TOKEN_PLAN_API_KEY: 'test-dedicated' });

  // Без привязки общий ключ voice не подменяет именованный ключ Token Plan,
  // а для Model Studio по-прежнему проверяется форматом самого voice.
  process.env.GRIGDESK_VOICE_QWEN_API_KEY = 'test-voice-key';
  assert.deepEqual(profile.cloudEnv('qwencloud-token'), { TOKEN_PLAN_API_KEY: 'test-dedicated' });
  assert.deepEqual(profile.cloudEnv('model-studio'), { GRIGDESK_VOICE_QWEN_API_KEY: 'test-voice-key' });
  process.env.GRIGDESK_VOICE_QWEN_SERVICE = 'qwencloud-token';
  assert.deepEqual(profile.cloudEnv('qwencloud-token'), { GRIGDESK_VOICE_QWEN_API_KEY: 'test-voice-key' });
  assert.deepEqual(profile.cloudEnv('model-studio'), {});

  process.env.GRIGDESK_VOICE_QWEN_SERVICE = 'model-studio';
  assert.deepEqual(profile.cloudEnv('model-studio'), { GRIGDESK_VOICE_QWEN_API_KEY: 'test-voice-key' });

  delete process.env.GRIGDESK_VOICE_QWEN_API_KEY;
  delete process.env.DASHSCOPE_API_KEY;
  assert.deepEqual(profile.cloudEnv('model-studio'), {});
  process.env.GRIGDESK_VOICE_QWEN_SERVICE = 'qwencloud-token';
  assert.equal(profile.preferred(), 'qwen-token');
  assert.deepEqual(profile.cloudEnv('qwencloud-token'), { TOKEN_PLAN_API_KEY: 'test-dedicated' });
  assert.deepEqual(profile.cloudEnv('model-studio'), {});
});

test('декодер получает только путь, домашний каталог и прокси сервера', () => {
  const env = decoderEnv({
    PATH: '/usr/bin',
    HOME: '/home/sound',
    HTTPS_PROXY: 'http://proxy:3128',
    DASHSCOPE_API_KEY: 'cloud-secret',
    TOKEN_PLAN_API_KEY: 'plan-secret',
    GRIGDESK_VOICE_QWEN_API_KEY: 'voice-secret',
    GRIGDESK_PORT: '37307',
  });

  assert.deepEqual(env, {
    PATH: '/usr/bin',
    HOME: '/home/sound',
    HTTPS_PROXY: 'http://proxy:3128',
  });
});

test('недоступная подписка не меняет выбранный тариф на готовый платный API', async t => {
  const { options } = await fixture(t);
  const local = options.engines.filter(item => item.id !== 'qwen-token');

  assert.equal((await voiceCatalog(local, 'qwen-token')).preferred, 'qwen-token');
  assert.equal((await voiceCatalog(local, '')).preferred, 'silero');
  assert.equal((await voiceCatalog(local, 'qwen-studio')).preferred, 'qwen-studio');
});

test('выбор профиля, инструкции и голоса до платного вызова, повтор без нового синтеза', async (t) => {
  const { app, cli, disabled, post } = await fixture(t);

  assert.equal((await post(base + '/speak', speech, 'cli')).statusCode, 403);
  disabled.add('sound');
  assert.equal((await app.inject('/api/sound')).statusCode, 403);
  disabled.clear();

  const catalog = (await app.inject('/api/sound/voices')).json();

  assert.equal(catalog.preferred, 'qwen-token');
  assert.equal(catalog.profiles.find((item) => item.id === 'qwen-token').instruction, true);
  assert.equal(catalog.profiles.find((item) => item.id === 'piper').ready, false);
  assert.equal(JSON.stringify(catalog).includes(cli.voiceBin), false);

  for (const change of [
    { language: 'ru' },
    { voice: 'missing' },
    { text: 'x'.repeat(2001) },
    { engine: 'codex' },
    {
      engine: 'qwen-studio',
      language: 'ru',
      voice: 'Cherry',
      pace: 'normal',
    },
  ]) {
    const result = await post(base + '/speak', {
      ...speech,
      ...change,
    });

    assert.ok([400, 409].includes(result.statusCode), result.body);
  }

  const first = await post(base + '/speak', speech);

  assert.equal(first.statusCode, 200, first.body);
  assert.deepEqual((await post(base + '/speak', speech)).json(), first.json());

  const generated = (await readFile(cli.calls, 'utf8')).trim().split('\n')
    .map((line) => JSON.parse(line)).filter((args) => args[0] === 'generate');

  assert.equal(generated.length, 1);

  const args = generated[0];

  assert.equal(args[args.indexOf('--service') + 1], 'qwencloud-token');
  assert.equal(args[args.indexOf('--instruction') + 1], speech.instruction);
  assert.equal(args[args.indexOf('--language') + 1], 'en');
  assert.equal(args[args.indexOf('--pace') + 1], speech.pace);
  assert.equal(args[args.indexOf('--text') + 1], speech.text);

  const item = first.json().takes[0];

  assert.equal(item.durationMs, 1500);
  assert.equal(item.peaks.length, 160);
  assert.ok(item.peaks.every((peak) => peak > 0 && peak <= 100));
  assert.equal(item.saved, false);
  assert.equal(first.body.includes(cli.marker), false);
});

test('второе окно не ставит вызов в очередь, отмена каталога не запускает синтез', async t => {
  const { service, options, cli } = await fixture(t);
  const engine = options.engines.find(item => item.id === speech.engine);
  const doctor = engine.doctor;

  engine.doctor = async () => {
    service.cancel();

    return doctor.call(engine);
  };

  const pending = service.create(take, speech, false);

  await assert.rejects(service.create('b'.repeat(32), speech, false), /sound_busy/u);
  await assert.rejects(pending, { name: 'AbortError' });
  assert.deepEqual(await service.list(), []);
  await assert.rejects(stat(cli.requests), { code: 'ENOENT' });

  engine.doctor = doctor;
  assert.equal((await service.create(take, speech, false)).takes.length, 1);
});

test('отмена через HTTP названа cancelled, а не ошибкой библиотеки или квоты', async t => {
  const { service, options, post } = await fixture(t);
  const engine = options.engines.find(item => item.id === speech.engine);
  const { doctor, synthesize } = engine;

  engine.doctor = async () => {
    service.cancel();

    return doctor.call(engine);
  };

  const before = await post(base + '/speak', speech);

  assert.equal(before.statusCode, 499, before.body);
  assert.equal(before.json().error, 'cancelled');

  engine.doctor = doctor;
  engine.synthesize = async () => {
    service.cancel();

    throw new Error('процесс убит по сигналу');
  };

  const during = await post(base + '/speak', speech);

  assert.equal(during.statusCode, 499, during.body);
  assert.equal(during.json().error, 'cancelled');
  assert.deepEqual(await service.list(), []);
  assert.equal(JSON.stringify(during.json()).includes('убит'), false);

  engine.synthesize = synthesize;
  assert.equal((await post(base + '/speak', speech)).statusCode, 200);
});

test('файл без записи в индексе убирается, чужие имена остаются', async t => {
  const { options, post, service } = await fixture(t);
  const orphan = path.join(options.directory, 'c'.repeat(32) + '.wav');
  const foreign = path.join(options.directory, 'notes.txt');
  const odd = path.join(options.directory, 'C'.repeat(32) + '.wav');

  // Сирота отличается от чужих имён только формой идентификатора в имени файла:
  // все три создаются в каталоге студии до первого обращения к библиотеке.
  async function scatter() {
    await mkdir(options.directory, {
      recursive: true,
    });
    await writeFile(orphan, 'обрыв после записи');
    await writeFile(foreign, 'не дубль');
    await writeFile(odd, 'не идентификатор');
  }

  await scatter();
  assert.deepEqual(await createSoundService(options).list(), []);
  await assert.rejects(stat(orphan), { code: 'ENOENT' });
  assert.equal(await readFile(foreign, 'utf8'), 'не дубль');
  assert.equal(await readFile(odd, 'utf8'), 'не идентификатор');

  await scatter();

  const result = await post(base + '/speak', speech);

  assert.equal(result.statusCode, 200, result.body);
  await assert.rejects(stat(orphan), { code: 'ENOENT' });
  assert.deepEqual((await service.list()).map(item => item.id), [take]);
  assert.equal(await readFile(foreign, 'utf8'), 'не дубль');
});

test('проблемы индекса и лимит хранилища останавливают вызов до списания квоты', async t => {
  const { service, post, options, cli } = await fixture(t);
  const index = path.join(options.directory, 'library.json');
  const [item] = (await service.create(take, speech, false)).takes;
  const calls = await readFile(cli.calls, 'utf8');
  const next = '/api/sound/takes/' + 'b'.repeat(32) + '/speak';

  for (const bad of [[item, item], [{ ...item, peaks: [101] }], [{ ...item, kind: 'music' }]]) {
    await writeFile(index, JSON.stringify(bad));
    assert.equal((await post(next, speech)).json().error, 'library_error');
    assert.equal(await readFile(index, 'utf8'), JSON.stringify(bad));
  }

  const full = Array.from({ length: 128 }, (_, n) => ({
    ...item,
    id: n.toString(16).padStart(32, '0'),
  }));

  for (const records of [full, full.slice(0, 32).map(row => ({ ...row, size: 64 * 1024 * 1024 }))]) {
    await writeFile(index, JSON.stringify(records));
    assert.equal((await post(next, speech)).json().error, 'library_full');
  }

  assert.equal(await readFile(cli.calls, 'utf8'), calls);
});

test('библиотека переживает перезапуск, доступ и весь WAV проверяются до выдачи', async (t) => {
  const { app, options, cli, post } = await fixture(t);

  const spoken = await post(base + '/speak', {
    ...speech,
    engine: 'silero',
    language: 'ru',
    text: 'з+амок и зам+ок',
    voice: 'xenia',
    instruction: '',
  });

  assert.equal(spoken.statusCode, 200, spoken.body);
  assert.equal((await readFile(cli.stdin, 'utf8')).trim(), 'з+амок и зам+ок');

  const pinned = await app.inject({
    method: 'PUT',
    url: base,
    payload: { saved: true },
  });

  assert.equal(pinned.json().takes[0].saved, true);
  assert.deepEqual(await createSoundService(options).list(), pinned.json().takes);

  const bytes = await readFile(cli.marker + '.wav');
  const audio = await app.inject(base + '/audio');

  assert.equal(audio.headers['content-type'], 'audio/wav');
  assert.equal(audio.headers['cache-control'], 'private, no-store');
  assert.ok(bytes.equals(audio.rawPayload));
  assert.throws(() => inspectWave(bytes.subarray(0, -2)), /bad_audio/u);

  assert.equal((await app.inject({
    method: 'DELETE',
    url: base,
  })).json().takes.length, 0);
  assert.equal((await app.inject(base + '/audio')).statusCode, 404);
  assert.equal((await app.inject('/api/sound/takes/invalid/audio')).statusCode, 400);
});

test('читатель чата решает доступ, оригинал и адрес не нужны сохранённому звуку', async (t) => {
  const { root, service, cli, post, app } = await fixture(t);
  const file = path.join(root, 'effect.mp3');

  await promisify(execFile)('ffmpeg', ['-v', 'error', '-i', cli.marker + '.wav', file]);

  service.connectChat(async (id, name) => id === 'allowed' && file === name ? {
    stream: createReadStream(file),
    type: 'audio/mpeg',
    size: (await stat(file)).size,
  } : null);

  const input = {
    kind: 'effect',
    chatId: 'other',
    file,
  };

  assert.equal((await post(base + '/import', input)).statusCode, 404);
  input.chatId = 'allowed';

  const result = await post(base + '/import', input);

  assert.equal(result.statusCode, 200, result.body);
  assert.equal(result.json().takes[0].kind, 'effect');
  await assert.rejects(service.audio(take, true), /bad_audio/);
  assert.equal(result.body.includes(root), false);
  await rm(file);
  assert.equal(inspectWave((await app.inject(base + '/audio')).rawPayload).durationMs, 1500);
});

test('FFmpeg приводит AIFF, CAF и многоканальный WAV из чата к стерео PCM16', async t => {
  const { root, service, cli, post } = await fixture(t);
  const formats = [
    ['aiff', 'audio/aiff'],
    ['caf', 'audio/x-caf'],
    ['wav', 'audio/wav'],
  ];

  for (const [index, [ext, type]] of formats.entries()) {
    const file = path.join(root, 'sample.' + ext);
    const channels = ext === 'wav' ? '6' : '1';

    await promisify(execFile)('ffmpeg', ['-v', 'error', '-i', cli.marker + '.wav', '-ac', channels, file]);
    service.connectChat(async () => ({
      stream: createReadStream(file),
      type,
      size: (await stat(file)).size,
    }));

    const id = String(index).repeat(32);
    const result = await post('/api/sound/takes/' + id + '/import', {
      chatId: 'allowed',
      kind: 'music',
      file,
    });

    assert.equal(result.statusCode, 200, result.body);

    const item = result.json().takes[0];

    assert.equal(item.durationMs, 1500);
    assert.ok(item.size >= 1500 * 48 * 4);
    await assert.rejects(service.audio(id, true), /bad_audio/u);
  }
});

test('готовый дубль в сцене сохраняется после удаления из студии и пересборки', async (t) => {
  const film = await recordedFixture(t);
  const { app, disabled, post } = await fixture(t, film);
  const project = await film.service.readProject(film.project.id);
  const endpoint = '/api/showcase/' + project.id + '/scenes/' + project.scenes[0].id + '/audio';
  const payload = {
    expectedRevision: project.revision,
    takeId: take,
  };

  assert.equal((await post(base + '/speak', speech)).statusCode, 200);

  for (const plugin of ['sound', 'showcase']) {
    disabled.add(plugin);
    assert.equal((await post(endpoint, payload)).statusCode, 403);
    disabled.delete(plugin);
  }

  const inserted = await post(endpoint, payload);

  assert.equal(inserted.statusCode, 200, inserted.body);

  const saved = inserted.json();

  assert.equal(saved.scenes[0].audioSource.kind, 'recorded');
  assert.equal(saved.scenes[0].audioSource.take.engine, 'qwen-token');
  assert.equal(saved.scenes[0].audioSource.take.peaks.length, 160);
  assert.equal(saved.scenes[0].narration, project.scenes[0].narration);
  assert.equal((await post(endpoint, payload)).json().error, 'revision_conflict');
  await app.inject({
    method: 'DELETE',
    url: base,
  });

  film.removeStand();

  const job = await film.service.startBuild(saved.id, saved.revision, 'retained-sound');
  const done = await settleBuild(film.service, job.id);

  assert.equal(done.state, 'succeeded', JSON.stringify(done.error));

  const result = await film.service.readProject(project.id);

  assert.equal(result.scenes[0].audio.contentHash, saved.scenes[0].audio.contentHash);
  assert.deepEqual(result.scenes[0].audioSource, saved.scenes[0].audioSource);
  assert.equal(result.latestFinal.current, true);
});
