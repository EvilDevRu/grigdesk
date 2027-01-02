import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';

import pack from '../../shared/media/tinyasr.json' with { type: 'json' };
import { MediaAdapter } from '../../server/src/adapters/media.ts';
import { PrefsStore } from '../../server/src/lib/prefsStore.ts';
import { SpeechRuntime } from '../../server/src/lib/speech/runtime.ts';
import {
  SpeechDriverRegistry,
  normalizeFileSpeech,
  speechRegistry,
} from '../../server/src/lib/speech/driverCatalog.ts';
import { SpeechInstallationService } from '../../server/src/lib/speech/installation.ts';
import { wavHeader } from '../../server/src/lib/speech/chatPcm.ts';
import { TinyAssets, probeTiny, tinyAssets } from '../../server/src/lib/speech/tinyasr/assets.ts';
import { runTiny } from '../../server/src/lib/speech/tinyasr/run.ts';
import { decodeIngestJob, encodeIngestJob } from '../../server/src/lib/speech/transport.ts';
import { normalizeSpeechSettings, validateSpeechPatch } from '../../server/src/lib/speechSettings.ts';
import settingsModule from '../../server/src/modules/settings/index.ts';

const require = createRequire(new URL('../../server/package.json', import.meta.url));
const Fastify = require('fastify');

const preferences = {
  engine: 'tinyasr',
  videoEngine: 'whisper',
  language: 'ru',
  videoLanguage: 'en',
  model: 'medium',
  videoModel: 'small',
  device: 'cpu',
  dictionary: 'GrigDesk',
};

/**
 * Изолированные данные и отключённые Python-пробы позволяют проверить выбор
 * драйверов даже в окружении без FFmpeg и пользовательских весов.
 */
async function fixture(t, settings = preferences, overrides = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'speech-drivers-'));
  const options = {
    mediaDir: path.join(root, 'media'),
    mediaHfDir: path.join(root, 'models'),
    pythonPath: path.join(root, 'missing'),
    settings,
    deps: {
      preflight: () => ({
        ok: true,
        checks: [],
      }),
      probeSpeechModelCache: () => ['medium', 'small'].map((modelId) => ({
        modelId,
        cached: true,
      })),
      runCudaCanary: () => ({ state: 'no_device' }),
      probeMediaTools: () => [],
      ...overrides,
    },
  };
  const runtime = new SpeechRuntime(options);
  const media = new MediaAdapter({ speechRuntime: runtime });

  t.after(async () => {
    await runtime.shutdown();
    await rm(root, {
      recursive: true,
      force: true,
    });
  });

  return {
    root,
    options,
    runtime,
    media,
  };
}

test('Старое значение browser не меняет серверное распознавание и не наследуется встречами', () => {
  const old = normalizeSpeechSettings({
    engine: 'browser',
    language: 'en',
    videoQuality: 'accurate',
  });

  assert.equal(old.videoEngine, 'whisper');
  assert.equal(old.videoLanguage, null);
  assert.equal(speechRegistry.selected(old, 'dictation').description.id, 'whisper');
  assert.equal(speechRegistry.selected(old, 'video').resolve(old, 'video').language, 'en');
  assert.equal(speechRegistry.selected(old, 'video').resolve(old, 'video').model, 'large-v3-turbo');
  assert.deepEqual(validateSpeechPatch(preferences), preferences);
  assert.throws(() => validateSpeechPatch({ videoEngine: 'browser' }));
  assert.throws(() => validateSpeechPatch({ engine: 'unregistered' }));
  assert.throws(() => validateSpeechPatch({ videoLanguage: 'unknown' }));
  assert.throws(() => validateSpeechPatch({ dictionary: 'а\0б' }));
  assert.throws(() => validateSpeechPatch({ model: pack.modelId }));
});

test('Контракт v1 проверяет уникальность ID и поддерживаемые сценарии', () => {
  const tiny = speechRegistry.get('tinyasr');
  const driver = {
    ...tiny,
    description: {
      ...tiny.description,
      id: 'dictation-only',
      scenarios: ['dictation'],
    },
  };
  const registry = new SpeechDriverRegistry([driver]);

  assert.equal(registry.get('dictation-only', 'dictation'), driver);
  assert.throws(() => registry.get('dictation-only', 'video'));
  assert.throws(() => new SpeechDriverRegistry([driver, driver]));
  assert.throws(() => registry.get('other'));

  for (const patch of [
    { api: 2 },
    { id: '../other' },
    { models: [] },
    { scenarios: ['invalid'] },
    { languages: [] },
  ]) {
    const description = {
      ...driver.description,
      ...patch,
    };

    assert.throws(() => new SpeechDriverRegistry([{
      ...driver,
      description,
    }]));
  }
});

test('Диктовка и встреча выбирают разные движки, модели и языки в обе стороны', async (t) => {
  const recordings = [];
  const meetings = [];
  const { runtime, media } = await fixture(t, preferences, {
    ingestRecording(input) {
      recordings.push(input.speech);

      return { transcript: { segments: [] } };
    },
    startIngestJob(input) {
      meetings.push(input.speech);

      return { jobId: 'meeting' };
    },
  });
  const result = await runtime.transcribe({ filePath: 'dictation.wav' });

  media.ingest({ filePath: 'meeting.ogg' });
  assert.equal(result.execution.engine, 'tinyasr');
  assert.deepEqual(recordings[0], {
    driverId: 'tinyasr',
    scenario: 'dictation',
    model: pack.modelId,
    language: 'ru',
    dictionary: 'GrigDesk',
  });
  assert.equal(meetings[0].model, 'small');
  assert.equal(meetings[0].language, 'en');
  assert.equal(meetings[0].scenario, 'video');

  runtime.applyRuntimeSettings({
    ...preferences,
    engine: 'whisper',
    videoEngine: 'tinyasr',
    videoLanguage: 'uk',
  });

  const other = await runtime.transcribe({ filePath: 'dictation.wav' });

  media.ingest({ filePath: 'meeting.ogg' });
  assert.equal(other.execution.engine, 'whisper');
  assert.equal(recordings[1].model, 'medium');
  assert.equal(recordings[1].language, 'ru');
  assert.equal(meetings[1].driverId, 'tinyasr');
  assert.equal(meetings[1].language, 'uk');
  assert.equal(meetings[1].model, pack.modelId);
  assert.ok(!('device' in meetings[1]));
  assert.ok(!('initialPrompt' in meetings[1]));

  const saved = encodeIngestJob({
    speech: meetings[1],
    jobId: 'meeting',
    filePath: 'meeting.ogg',
    workDir: 'work',
  });

  runtime.applyRuntimeSettings(preferences);
  assert.deepEqual(decodeIngestJob(JSON.stringify(saved)).speech, meetings[1]);

  for (const patch of [{ driverId: 'unknown' }, { model: 'small' }, { scenario: 'dictation' }]) {
    const speech = {
      ...meetings[1],
      ...patch,
    };

    assert.throws(() => normalizeFileSpeech(speech, 'video'));
  }
});

test('Отсутствие модели не запускает другой движок, FFmpeg или прогрев', async (t) => {
  const { runtime, media, root } = await fixture(t);
  const filePath = path.join(root, 'input.wav');

  await writeFile(filePath, Buffer.concat([wavHeader(32000), Buffer.alloc(32000)]));
  await assert.rejects(runtime.transcribe({ filePath }), { code: 'speech_model_missing' });
  await assert.rejects(runtime.warmup(), { code: 'speech_unavailable' });
  await assert.rejects(runtime.startStream(), { code: 'speech_unavailable' });

  const status = await runtime.capabilities();

  assert.equal(status.local.ready, false);
  assert.equal(status.dictationModel, pack.modelId);
  assert.equal(status.video.ready, true);
  assert.equal(status.videoModel, 'small');

  const meeting = await media.doctor();

  assert.equal(meeting.ok, true);
  assert.equal(meeting.models[0].modelId, 'medium');
  assert.deepEqual(status.drivers.map((driver) => driver.id), ['whisper', 'tinyasr']);

  runtime.applyRuntimeSettings({
    ...preferences,
    engine: 'whisper',
    videoEngine: 'tinyasr',
  });
  assert.equal((await runtime.capabilities()).local.ready, true);

  const other = await media.doctor();

  assert.equal(other.ok, false);
  assert.equal(other.models[0].modelId, pack.modelId);
});

test('Диагностика встречи TinyASR не запускает проверки Python и CUDA', async (t) => {
  const calls = [];
  const { media } = await fixture(t, {
    ...preferences,
    engine: 'whisper',
    videoEngine: 'tinyasr',
  }, {
    preflight: () => calls.push('python'),
    probeSpeechModelCache: () => calls.push('whisper'),
    runCudaCanary: () => calls.push('cuda'),
    probeMediaTools() {
      calls.push('ffmpeg');

      return [];
    },
  });
  const meeting = await media.doctor();

  assert.deepEqual(calls, ['ffmpeg']);
  assert.equal(meeting.videoEngine, 'tinyasr');
  assert.equal(meeting.videoModel, pack.modelId);
  assert.equal(meeting.local.ready, false);
  assert.equal(meeting.environmentReady, true);
});

test('Отказ проверки Whisper не мешает другому движку и диагностике FFmpeg', async (t) => {
  const { runtime, media } = await fixture(t, {
    ...preferences,
    videoEngine: 'tinyasr',
  }, {
    preflight() {
      throw new Error('недоступно');
    },
    probeMediaTools: () => [{
      name: 'ffprobe',
      ok: false,
    }],
  });
  const report = await runtime.capabilities();

  assert.deepEqual(report.drivers[0].readyModels, []);
  assert.equal(report.drivers[1].id, 'tinyasr');
  assert.equal(report.environmentReady, true);
  assert.equal(report.local.ready, false);
  assert.equal(report.video.reason, 'ffprobe');
  assert.equal((await media.doctor()).environmentReady, false);
});

test('Выбор TinyASR в Windows оставляет ограничение на встречи только у встроенного Whisper', async (t) => {
  const { options } = await fixture(t);
  const runtime = new SpeechRuntime({
    ...options,
    windowsWhisper: {
      close() {},
      readiness: async () => ({
        environmentReady: true,
        environmentChecks: [],
        models: [],
      }),
    },
  });

  t.after(() => runtime.shutdown());

  const report = await runtime.capabilities();

  assert.equal(report.windowsWhisper, true);
  assert.equal(report.dictationBackend, undefined);
  assert.deepEqual(report.drivers[0].scenarios, ['dictation']);
  assert.deepEqual(report.drivers[1].scenarios, ['dictation', 'video']);
  assert.match(report.video.reason, /только диктовку/);
  assert.throws(() => runtime.startVideoJob({ filePath: 'file.ogg' }), /только диктовку/);
});

test('Отмена и обслуживание учитывают занятую файловую диктовку', async (t) => {
  const started = Promise.withResolvers();
  const { runtime } = await fixture(t, preferences, {
    ingestRecording({ signal }) {
      started.resolve();

      return new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    },
  });
  const abort = new AbortController();
  const pending = runtime.transcribe({
    filePath: 'recording.wav',
    signal: abort.signal,
  });

  await started.promise;
  await assert.rejects(runtime.prepareMaintenance(), { code: 'speech_stream_busy' });
  abort.abort();
  await assert.rejects(pending, { name: 'AbortError' });

  const release = await runtime.prepareMaintenance();

  await assert.rejects(runtime.transcribe({ filePath: 'input.wav' }), { code: 'speech_unavailable' });
  release();
});

test('Битый пакет, неверная контрольная сумма и подмена модуля не активируют TinyASR', async (t) => {
  const { options } = await fixture(t);
  const assets = new TinyAssets(options.mediaHfDir, async (url, init) => {
    assert.equal(url, ['https://raw.githubusercontent.com', pack.repo, pack.revision,
      pack.files.model.name].join('/'));
    assert.equal(init.redirect, 'error');
    assert.equal(init.credentials, 'omit');

    return new Response('broken');
  });
  const abort = new AbortController();

  await assert.rejects(assets.install('install', pack.modelId, abort.signal, async () => {}), /SHA-256/);
  assert.equal(await assets.ready(), false);
  assert.equal((await assets.inspect()).installed, false);
  await writeFile(path.join(assets.directory, 'tinyasr.wasm'), Buffer.alloc(pack.files.wasm.size));
  await assert.rejects(runTiny({ directory: assets.directory }), { code: 'speech_unavailable' });
  abort.abort();
  await assert.rejects(runTiny({ directory: assets.directory }, abort.signal), { name: 'AbortError' });
});

test('API сохраняет оба выбора, проверяет пакет и изолирует журналы движков', async (t) => {
  const { options, root, runtime } = await fixture(t, {});
  const prefs = new PrefsStore({ prefsPath: path.join(root, 'prefs.json') });
  const service = new SpeechInstallationService({
    ...options,
    dataHome: root,
    rootDir: root,
    prepareMaintenance: () => runtime.prepareMaintenance(),
    refresh: () => runtime.invalidateCapabilities(),
  });
  const app = Fastify({ logger: false });

  await app.register(settingsModule, {
    prefs,
    speechRuntime: runtime,
    speechInstallation: service,
    factoryDebug: {},
  });
  t.after(() => app.close());

  const url = '/api/settings/speech';
  const save = await app.inject({
    method: 'POST',
    url,
    payload: preferences,
  });

  assert.equal(save.statusCode, 200);
  assert.equal(save.json().capabilities.drivers[1].selected.dictation, pack.modelId);

  const current = (await app.inject(url)).json();

  assert.equal(current.settings.engine, 'tinyasr');
  assert.equal(current.settings.videoEngine, 'whisper');
  assert.equal(current.capabilities.video.ready, true);
  assert.equal(current.capabilities.local.ready, false);

  const install = url + '/installation';

  assert.equal((await app.inject(install + '?driver=unknown')).statusCode, 400);

  for (const driver of ['unknown', 'whisper']) {
    const invalid = await app.inject({
      method: 'POST',
      url: install + '/uninstall?driver=' + driver,
      payload: { driver: 'tinyasr' },
    });

    assert.equal(invalid.statusCode, 400);
  }

  for (const payload of [
    { driver: 'unknown' },
    { driver: 'tinyasr', modelId: 'medium' },
    { driver: 'whisper', modelId: pack.modelId },
    { driver: 'tinyasr', cuda: true },
  ]) {
    const invalid = await app.inject({
      method: 'POST',
      url: install + '/install',
      payload,
    });

    assert.equal(invalid.statusCode, 400);
  }

  const assets = new TinyAssets(options.mediaHfDir);

  await mkdir(assets.directory, { recursive: true });
  await writeFile(path.join(assets.directory, 'installed'), pack.revision);
  assert.equal((await app.inject(install + '?driver=tinyasr')).json().installed, true);
  assert.equal((await app.inject(install)).json().installed, false);

  const remove = await app.inject({
    method: 'POST',
    url: install + '/uninstall?driver=tinyasr',
    payload: {},
  });

  assert.equal(remove.statusCode, 202);

  const tiny = service.forDriver('tinyasr');

  for (let attempt = 0; attempt < 100 && (await tiny.current()).job.status === 'running'; attempt++) {
    await wait(10);
  }

  assert.equal((await tiny.current()).job.status, 'succeeded');
  assert.equal((await service.current()).job, null);
  assert.equal(prefs.read().speech.engine, 'tinyasr');
});

test('Пробы TinyASR без сети держат один экземпляр на каталог и замечают смену комплекта', async (t) => {
  const { options } = await fixture(t, preferences);
  const assets = tinyAssets(options.mediaHfDir);

  assert.equal(tinyAssets(options.mediaHfDir), assets);
  assert.notEqual(tinyAssets(path.join(options.mediaHfDir, 'another')), assets);

  await mkdir(assets.directory, { recursive: true });
  await writeFile(path.join(assets.directory, 'installed'), pack.revision);

  // Долгоживущий экземпляр хранит лишь сверку хэшей: маркер без весов и потеря
  // маркера замечаются тем же экземпляром, готовность не кэшируется.
  assert.equal((await probeTiny(options.mediaHfDir)).models[0].cached, false);
  assert.equal(tinyAssets(options.mediaHfDir), assets);
  await rm(assets.directory, { recursive: true, force: true });
  assert.equal((await probeTiny(options.mediaHfDir)).models[0].cached, false);
});

const fixtureFiles = process.env.GRIGDESK_TEST_TINYASR_FILES;
const fixturePcm = process.env.GRIGDESK_TEST_TINYASR_PCM;

test('Полная проверка весов TinyASR, автоязыка, диктовки и отдельного процесса встречи', {
  skip: !fixtureFiles || !fixturePcm,
  timeout: 120_000,
}, async (t) => {
  const { runtime, options, root, media } = await fixture(t, {
    ...preferences,
    language: 'auto',
    videoEngine: 'tinyasr',
    videoLanguage: 'ru',
  });
  const assets = new TinyAssets(options.mediaHfDir, async (url) => {
    const file = path.join(fixtureFiles, ...url.split('/').slice(-2));

    return new Response(await readFile(file));
  });
  const signal = AbortSignal.timeout(90_000);

  await assets.install('install', pack.modelId, signal, async () => {});
  assert.equal(await assets.ready(), true);

  const pcm = await readFile(fixturePcm);
  const filePath = path.join(root, 'sample.wav');

  await writeFile(filePath, Buffer.concat([wavHeader(pcm.length), pcm]));

  const result = await runtime.transcribe({
    filePath,
    signal,
  });

  assert.equal(result.execution.engine, 'tinyasr');
  assert.equal(result.transcript.language, 'ru');
  assert.ok(result.transcript.segments.length);
  assert.equal(result.transcript.wordTimingStatus, 'valid');

  const { jobId } = media.ingest({ filePath });

  runtime.applyRuntimeSettings(preferences);

  const snapshot = JSON.parse(await readFile(path.join(media.jobsDir, jobId + '.json'), 'utf8'));

  assert.deepEqual(snapshot.runtime, { mediaHfDir: options.mediaHfDir });

  let status = media.status(jobId);

  while (status.status === 'running') {
    signal.throwIfAborted();
    await wait(100);
    status = media.status(jobId);
  }

  assert.equal(status.status, 'done', status.error);
  assert.equal(status.result.execution.engine, 'tinyasr');
  assert.equal(status.result.transcript.wordTimingStatus, 'valid');
  assert.equal(status.result.transcript.segments[0].text, result.transcript.segments[0].text);

  const delayed = path.join(root, 'pause.pcm');
  const pause = Buffer.alloc(32_000 * 32);
  const request = {
    directory: assets.directory,
    source: {
      file: delayed,
      offset: 0,
      language: 'auto',
      dictionary: preferences.dictionary,
      progressFile: null,
    },
  };

  await writeFile(delayed, pause);

  const silence = await runTiny(request, signal);

  assert.deepEqual(silence.segments, []);
  await writeFile(delayed, Buffer.concat([pause, pcm]));

  const controller = new AbortController();
  const interrupted = runTiny(request, controller.signal);

  controller.abort();
  await assert.rejects(interrupted, { name: 'AbortError' });

  const afterPause = await runTiny(request, signal);

  assert.equal(afterPause.language, 'ru');
  assert.ok(afterPause.segments[0].start >= 31);
  assert.equal(afterPause.wordTimingStatus, 'valid');
});
