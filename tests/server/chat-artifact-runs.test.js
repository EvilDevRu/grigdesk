import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import {
  CHAT_ARTIFACT_RETENTION_MS, ChatArtifactRuns,
} from '../../server/src/lib/chat/artifactRuns.ts';
import { CHAT_AUDIO_LIMIT, CHAT_VIDEO_LIMIT } from '../../server/src/lib/chat/media.ts';
import { DocumentReader } from '../../server/src/lib/documents/reader.ts';
import { StorageBudgetError } from '../../server/src/lib/storageBudget.ts';
import authPlugin, { SESSION_COOKIE } from '../../server/src/plugins/auth.ts';
import formats from '../../shared/chat/audioFormats.json' with { type: 'json' };
import videoFormats from '../../shared/chat/videoFormats.json' with { type: 'json' };
import { cleanupArtifacts } from '../../shared/node/artifactsCleanup.ts';
import { acquireDirectoryLock } from '../../shared/node/directoryLock.ts';
import { CHAT_IMAGE_FIXTURES } from '../fixtures/chatImages.mjs';
import {
  chatAppFixture,
  controlledExecutor,
  saveChat,
  seedChatFile,
  TEST_MODEL_REF,
  turnBody,
  waitFor,
} from './helpers/chat-turns.js';

const linux = { skip: process.platform !== 'linux' };
const runId = () => `run-${randomUUID()}`;

test('Макет доступен как данные только своему чату и только из исходного запуска', linux, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'chat-visualization-'));
  const state = path.join(root, 'state');
  const artifacts = path.join(root, 'artifacts');
  const runs = new ChatArtifactRuns(path.join(state, 'chat-artifact-runs'), artifacts);

  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const { app } = await chatAppFixture(t, {
    root,
    executor: controlledExecutor().executor,
    configOverrides: { dataStateDir: state, artifactsDir: artifacts },
  });
  const id = 'mockup';
  const read = (file, chat = id) => app.inject({
    method: 'POST',
    url: '/api/chat/' + chat + '/visualization',
    payload: { path: file },
  });

  for (const chat of [id, 'other']) {
    const saved = await seedChatFile(app, {
      id: chat,
      modelRef: TEST_MODEL_REF,
      messages: [],
      createdAt: Date.now(),
    });

    assert.equal(saved.statusCode, 200);
  }

  const run = await runs.begin(id, runId(), 'sample');
  const folder = path.join(run.directory, 'ui');
  const file = path.join(folder, 'Мой макет.HTML');
  const content = '<button onclick="update()">Открыть</button>';

  await fs.mkdir(folder);
  await fs.writeFile(file, content);
  await run.finish();

  const result = await read(file);

  assert.equal(result.statusCode, 200, result.body);
  assert.match(result.headers['content-type'], /^application\/json/u);
  assert.match(result.headers['cache-control'], /no-store/u);
  assert.equal(result.headers['x-content-type-options'], 'nosniff');
  assert.deepEqual(result.json(), { content });
  assert.equal((await read(file, 'other')).statusCode, 404);
  assert.equal((await read(file, 'gone')).statusCode, 404);

  const outside = path.join(artifacts, 'foreign.html');

  await fs.writeFile(outside, 'private');
  await fs.symlink(outside, path.join(folder, 'link.html'));
  await fs.symlink(artifacts, path.join(folder, 'linked'));
  await fs.link(outside, path.join(folder, 'hard.html'));
  await fs.writeFile(path.join(folder, 'nul.html'), 'a\0b');
  await fs.writeFile(path.join(folder, 'bad.htm'), Buffer.from([255]));
  await fs.writeFile(path.join(folder, 'huge.html'), 'x'.repeat(1024 * 1024 + 1));
  await fs.writeFile(path.join(folder, 'data.txt'), content);

  for (const name of [
    'link.html', 'linked/foreign.html', 'hard.html', 'nul.html', 'bad.htm', 'huge.html',
    'data.txt', '../ui/Мой макет.HTML', './Мой макет.HTML',
  ]) {
    const refused = await read(folder + '/' + name);

    assert.equal(refused.statusCode, 404, name);
    assert.deepEqual(refused.json(), { error: 'visualization_unavailable' });
  }

  for (const value of [outside, 'file://' + file, null, {}, 'relative.html']) {
    assert.equal((await read(value)).statusCode, 404);
  }

  await fs.rename(run.directory, run.directory + '-saved');
  await fs.mkdir(folder, { recursive: true });
  await fs.writeFile(file, content);
  assert.equal((await read(file)).statusCode, 404);
});

const authHeaders = { cookie: SESSION_COOKIE + '=test' };
const asfVideo = '\x30\x26\xb2\x75\x8e\x66\xcf\x11\xa6\xd9\x00\xaa\x00\x62\xce\x6c'
  + '\xc0\xef\x19\xbc\x4d\x5b\xcf\x11\xa8\xfd\x00\x80\x5f\x5c\x44\x2b';
const mediaHeaders = {
  'audio/wav': 'RIFF....WAVEfmt ',
  'audio/mpeg': 'ID3\x04\0\0\0\0\0\0\xff\xfb\x90\x64',
  'audio/flac': 'fLaC\0\0\0\x22',
  'audio/ogg': 'OggS\0\x02' + '\0'.repeat(22) + 'OpusHead',
  'audio/aac': '\xff\xf1\x50\x80',
  'audio/mp4': '\0\0\0\x20ftypM4A ',
  'audio/aiff': 'FORM....AIFF',
  'audio/amr': '#!AMR\n',
  'audio/x-caf': 'caff\0\x01\0\0desc',
  'audio/x-ms-wma': '\x30\x26\xb2\x75\x8e\x66\xcf\x11\xa6\xd9\x00\xaa\x00\x62\xce\x6c'
    + '\x40\x9e\x69\xf8\x4d\x5b\xcf\x11\xa8\xfd\x00\x80\x5f\x5c\x44\x2b',
  'audio/webm': '\x1a\x45\xdf\xa3...webm...A_OPUS',
  'video/mp4': '\x00\x00\x00\x20ftypisom',
  'video/quicktime': '\x00\x00\x00\x14ftypqt  ',
  'video/3gpp': '\x00\x00\x00\x1cftyp3gp4',
  'video/3gpp2': '\x00\x00\x00\x1cftyp3g2a',
  'video/x-msvideo': 'RIFF....AVI LIST',
  'video/mpeg': '\x00\x00\x01\xba',
  'video/mp2t': ('\x47\x40\x11\x10' + '\x00'.repeat(184)).repeat(4),
  'video/ogg': 'OggS...\x80theora',
  'video/x-flv': 'FLV\x01\x05',
  'video/x-f4v': '\x00\x00\x00\x20ftypf4v ',
  'video/x-ms-wmv': asfVideo,
  'video/x-ms-asf': asfVideo,
  'video/webm': '\x1a\x45\xdf\xa3...webm...V_VP9...A_OPUS',
  'video/x-matroska': '\x1a\x45\xdf\xa3...matroska...V_MPEG4/ISO/AVC',
};

/**
 * В начале каждого образца только заголовок контейнера. Воспроизведение
 * декодером проверяется отдельно в Qt, здесь важны тип и точность передачи.
 */
function mediaSample(type) {
  const header = mediaHeaders[type];

  assert.ok(header);

  return Buffer.concat([Buffer.from(header, 'latin1'), Buffer.alloc(8000)]);
}

/**
 * Рабочая папка намеренно включает хранилище. Отказ чтения чужого запуска
 * должен сохраниться даже при такой конфигурации и при абсолютной ссылке.
 */
async function mediaFixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'chat-media-'));
  const state = path.join(root, 'state');
  const artifacts = path.join(root, 'artifacts');
  const mobile = path.join(root, 'mobile');
  const extra = path.join(root, 'second');
  const work = path.join(root, 'work');
  const runs = new ChatArtifactRuns(path.join(state, 'chat-artifact-runs'), artifacts);

  t.after(() => fs.rm(root, { force: true, recursive: true }));
  await fs.mkdir(work);
  await fs.mkdir(extra);

  const { app } = await chatAppFixture(t, {
    root,
    executor: {
      id: 'test-provider',
      workdir: { switch: 'resume', roots: 'multi' },
      async run() {
        assert.fail('Чтение файла не запускает исполнителя');
      },
    },
    prefs: {
      projects: {
        sample: {
          defaultRepoKey: 'main',
          repos: [{ key: 'main', dir: work }, { key: 'more', dir: extra }],
        },
      },
    },
    configOverrides: {
      dataStateDir: state,
      artifactsDir: artifacts,
      mobileDir: mobile,
    },
    beforeChat: async (server) => {
      await server.register(authPlugin, {
        authStore: {
          isConfigured: () => true,
          isValidSession: (id) => id === 'test',
        },
      });
    },
  });

  for (const id of ['first', 'second', 'project']) {
    await seedChatFile(app, {
      id,
      modelRef: TEST_MODEL_REF,
      workdir: id === 'project' ? {
        kind: 'project',
        projectId: 'sample',
        repoKey: null,
      } : { kind: 'path', path: root },
      messages: [],
      createdAt: Date.now(),
    });
  }

  const read = (file, id = 'first', auth = authHeaders, resource = 'media') => app.inject({
    method: 'POST',
    url: '/api/chat/' + id + '/' + resource,
    headers: auth,
    payload: { path: file },
  });

  return {
    app,
    root,
    work,
    extra,
    artifacts,
    runs,
    read,
  };
}

test('Аудио из запуска доступно только своему чату, с авторизацией и без кеширования', linux, async (t) => {
  const { runs, read, root, artifacts } = await mediaFixture(t);
  const run = await runs.begin('first', runId(), 'sample');
  const file = path.join(run.directory, 'Запись (2).WAV');
  const bytes = mediaSample('audio/wav');

  await fs.writeFile(file, bytes);
  await run.finish();

  assert.equal((await read(file, 'first', {})).statusCode, 401);

  const reply = await read(file);

  assert.equal(reply.statusCode, 200);
  assert.equal(reply.headers['content-type'], 'audio/wav');
  assert.ok((await read(file, 'first', authHeaders, 'audio')).rawPayload.equals(bytes));
  assert.equal(reply.headers['content-disposition'], 'attachment');
  assert.equal(Number(reply.headers['content-length']), bytes.length);
  assert.equal(reply.headers['x-content-type-options'], 'nosniff');
  assert.equal(reply.headers['cross-origin-resource-policy'], 'same-origin');
  assert.match(reply.headers['cache-control'], /no-store/u);
  assert.ok(reply.rawPayload.equals(bytes));

  for (const id of ['second', 'gone']) {
    assert.equal((await read(file, id)).statusCode, 404);
    assert.equal((await read(path.relative(root, file), id)).statusCode, 404);
  }

  const foreign = path.join(artifacts, 'foreign.wav');

  await fs.writeFile(foreign, bytes);
  assert.equal((await read(foreign)).statusCode, 404);
  await fs.symlink(foreign, path.join(run.directory, 'link.wav'));
  assert.equal((await read(path.join(run.directory, 'link.wav'))).statusCode, 404);
  await fs.rename(run.directory, run.directory + '-saved');
  await fs.mkdir(run.directory);
  await fs.writeFile(file, bytes);
  assert.equal((await read(file)).statusCode, 404);
});

test('Аудио и видео из рабочих папок сохраняют контейнер и размер', linux, async (t) => {
  const { work, extra, read } = await mediaFixture(t);

  for (const [ext, type] of [...Object.entries(formats), ...Object.entries(videoFormats)]) {
    const file = 'Файл 50%.' + ext;
    const bytes = mediaSample(type);

    await fs.writeFile(path.join(work, file), bytes);

    const reply = await read(file, 'project');

    assert.equal(reply.statusCode, 200, ext);
    assert.equal(reply.headers['content-type'], type);
    assert.ok(reply.rawPayload.equals(bytes));
  }

  const second = path.join(extra, 'второй.mp3');

  await fs.writeFile(second, mediaSample('audio/mpeg'));
  assert.equal((await read(second, 'project')).statusCode, 200);
  assert.equal((await read('второй.mp3', 'project')).statusCode, 404);
  await fs.writeFile(path.join(work, 'first.wav'), mediaSample('audio/wav'));
  await fs.rename(work, work + '-gone');
  assert.equal((await read(path.join(work, 'first.wav'), 'project')).statusCode, 404);
});

test('Карточка, плеер и скачивание распознают одни и те же видео запуска', linux, async (t) => {
  const { app, runs, read } = await mediaFixture(t);
  const run = await runs.begin('first', runId(), 'sample');
  const samples = new Map();

  for (const [ext, type] of Object.entries(videoFormats)) {
    const name = path.join(run.directory, 'Ролик.' + ext.toUpperCase());
    const bytes = mediaSample(type);

    await fs.writeFile(name, bytes);
    samples.set(name, { type, bytes });
  }

  await run.finish();

  const meta = await app.inject({
    method: 'POST',
    url: '/api/chat/first/results/meta',
    headers: authHeaders,
    payload: { paths: Array.from(samples.keys()) },
  });

  assert.equal(meta.statusCode, 200);

  const { files } = meta.json();

  assert.equal(files.length, samples.size);

  for (const item of files) {
    const { type, bytes } = samples.get(item.path);

    assert.equal(item.available, true, item.name);
    assert.equal(item.kind, 'video', item.name);
    assert.equal(item.size, bytes.length, item.name);

    for (const route of ['media', 'results/file']) {
      const reply = await read(item.path, 'first', authHeaders, route);

      assert.equal(reply.statusCode, 200, item.name);
      assert.equal(reply.headers['content-type'], type, item.name);
      assert.ok(reply.rawPayload.equals(bytes), item.name);
    }
  }
});

test('Видео проверяет владельца, тип и размер. Старый маршрут отдаёт только звук', linux, async (t) => {
  const { runs, read, work } = await mediaFixture(t);
  const run = await runs.begin('first', runId(), 'sample');
  const file = path.join(run.directory, 'Ролик (2).WEBM');
  const bytes = mediaSample('video/webm');

  await fs.writeFile(file, bytes);
  await run.finish();
  assert.equal((await read(file, 'first', {})).statusCode, 401);
  assert.equal((await read(file, 'second')).statusCode, 404);
  assert.equal((await read(file, 'first', authHeaders, 'audio')).statusCode, 404);

  const reply = await read(file);

  assert.equal(reply.statusCode, 200);
  assert.equal(reply.headers['content-type'], 'video/webm');
  assert.equal(reply.headers['content-disposition'], 'attachment');
  assert.match(reply.headers['cache-control'], /no-store/u);
  assert.ok(reply.rawPayload.equals(bytes));

  await fs.writeFile(path.join(work, 'audio.weba'), bytes);
  await fs.writeFile(path.join(work, 'source.ts'), 'export const id = "test"');
  await fs.writeFile(path.join(work, 'source.mts'), 'export const id = "test"');
  await fs.writeFile(path.join(work, 'bad.mp4'), mediaSample('video/x-msvideo'));
  await fs.writeFile(path.join(work, 'bad.asf'), mediaSample('audio/x-ms-wma'));
  await fs.writeFile(path.join(work, 'bad.3g2'), mediaSample('video/3gpp'));
  await fs.writeFile(path.join(work, 'bad.f4v'), mediaSample('video/mp4'));
  await fs.writeFile(path.join(work, 'large.mp4'), mediaSample('video/mp4'));
  await fs.truncate(path.join(work, 'large.mp4'), CHAT_VIDEO_LIMIT + 1);
  await fs.symlink(file, path.join(work, 'link.webm'));

  for (const name of ['audio.weba', 'source.ts', 'source.mts', 'bad.mp4', 'bad.asf', 'bad.3g2',
    'bad.f4v', 'large.mp4', 'link.webm']) {
    const result = await read(name, 'project');

    assert.equal(result.statusCode, 404, name);
    assert.deepEqual(result.json(), { error: 'media_unavailable' });
  }
});

test('Аудио отклоняет подмены, лишние адреса, служебные папки и превышение размера', linux, async (t) => {
  const { root, read, work } = await mediaFixture(t);
  const file = path.join(work, 'one.wav');
  const bytes = mediaSample('audio/wav');

  await fs.writeFile(file, bytes);
  await fs.symlink(file, path.join(root, 'link.wav'));
  await fs.symlink(work, path.join(root, 'alias'));
  await fs.writeFile(path.join(root, 'wrong.mp3'), bytes);
  await fs.writeFile(path.join(root, 'text.wav'), '<html>no audio</html>');
  await fs.writeFile(path.join(root, 'too-big.wav'), bytes);
  await fs.truncate(path.join(root, 'too-big.wav'), CHAT_AUDIO_LIMIT + 1);
  await fs.mkdir(path.join(root, 'directory.wav'));

  for (const dir of ['.state', '.git', 'state', 'chats', 'mobile']) {
    await fs.mkdir(path.join(root, dir), { recursive: true });
    await fs.writeFile(path.join(root, dir, 'private.wav'), bytes);
    assert.equal((await read(dir + '/private.wav')).statusCode, 404);
  }

  for (const name of [
    'link.wav', 'alias/one.wav', 'wrong.mp3', 'text.wav', 'directory.wav', 'too-big.wav', 'missing.wav',
    'work/../work/one.wav', './work/one.wav', 'work//one.wav', 'work/one.wav?x', 'work/one.wav#t',
    'file://' + file, 'https://other.invalid/file.mp3', 'file.wav\0', 'a'.repeat(4097) + '.wav', null, {},
  ]) {
    const reply = await read(name);

    assert.equal(reply.statusCode, 404, String(name));
    assert.deepEqual(reply.json(), { error: 'media_unavailable' });
    assert.match(reply.headers['cache-control'], /no-store/u);
  }

  await fs.link(file, path.join(root, 'other.wav'));
  assert.equal((await read(file)).statusCode, 404);
});

test('ограничения резервируют место только один раз и переживают перезапуск', linux, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'storage-limits-'));
  const index = path.join(root, 'index');
  const artifacts = path.join(root, 'artifacts');
  const runs = new ChatArtifactRuns(index, artifacts);
  const limits = {
    reserveGiB: 10,
    projectGiB: 12,
    runGiB: 5,
    revision: 0,
  };
  let free = 17;

  t.after(() => fs.rm(root, { recursive: true, force: true }));
  t.mock.method(fs, 'statfs', async () => ({
    blocks: 40,
    bavail: free,
    bsize: 1024 ** 3,
  }));

  const saved = await runs.budget.save('project', 'Проект', limits);

  assert.equal(saved.limits.revision, 1);
  await assert.rejects(runs.budget.save('project', 'Проект', {
    ...limits,
    revision: 1,
    runGiB: 13,
  }), { code: 'invalid-limits' });
  await assert.rejects(runs.budget.save('project', 'Проект', limits), { code: 'stale-limits' });

  const restarted = new ChatArtifactRuns(index, artifacts);

  assert.deepEqual((await restarted.budget.settings('project', 'Проект')).limits, saved.limits);
  assert.equal((await runs.budget.settings('other', 'Другой')).limits.projectGiB, 0);

  const [first, second] = await Promise.allSettled([
    runs.begin('first', runId(), 'project'), runs.begin('second', runId(), 'project'),
  ]);
  const completed = [first, second].find((item) => item.status === 'fulfilled');
  const refused = [first, second].find((item) => item.status === 'rejected');

  assert.equal(refused.reason.code, 'disk-reserve');
  assert.equal((await runs.budget.settings('project', 'Проект')).reservedBytes, 5 * 1024 ** 3);
  free = 40;

  const next = await runs.begin('next', runId(), 'project');

  await assert.rejects(runs.begin('excess', runId(), 'project'), { code: 'project-limit' });
  await next.finish();
  await completed.value.finish();
  assert.equal((await runs.budget.settings('project', 'Проект')).reservedBytes, 0);
  free = 10;
  await assert.rejects(runs.begin('without-project', runId(), null), { code: 'disk-reserve' });
});

test('ошибка создания папки сохраняет EACCES и освобождает резерв запуска', {
  skip: linux.skip || (process.getuid?.() === 0 && 'Для EACCES нужны права обычного пользователя'),
}, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'storage-mkdir-'));
  const artifacts = path.join(root, 'artifacts');
  const runs = new ChatArtifactRuns(path.join(root, 'index'), artifacts);
  const project = 'alpha';
  const projectRoot = path.join(artifacts, 'chat-runs', 'projects', project);

  await fs.mkdir(projectRoot, { recursive: true });
  t.after(async () => {
    await fs.chmod(projectRoot, 0o700);
    await fs.rm(root, { recursive: true, force: true });
  });

  const stat = await fs.statfs(root);

  t.mock.method(fs, 'statfs', async () => ({
    ...stat,
    blocks: 40,
    bavail: 30,
    bsize: 1024 ** 3,
  }));
  await fs.chmod(projectRoot, 0o500);

  // Ненулевой лимит запуска позволяет обнаружить утечку резерва в настройках.
  for (const [revision, runGiB] of [0, 1].entries()) {
    await runs.budget.save(project, 'Проект', {
      reserveGiB: 10,
      projectGiB: 0,
      runGiB,
      revision,
    });

    await assert.rejects(runs.begin('chat', runId(), project), (error) => {
      assert.equal(error.code, 'EACCES');
      assert.ok(!(error instanceof StorageBudgetError));

      return true;
    });
    assert.equal((await runs.budget.settings(project, 'Проект')).reservedBytes, 0);
  }
});

test('опрос диска во время хода действует только при положительном резерве', linux, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'storage-zero-reserve-'));
  const artifacts = path.join(root, 'artifacts');
  const runs = new ChatArtifactRuns(path.join(root, 'index'), artifacts);
  const active = [];

  t.after(async () => {
    try {
      await Promise.all(active.map((run) => run.finish()));
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  const stat = await fs.statfs(root);
  let free = 30;

  t.mock.method(fs, 'statfs', async () => ({
    ...stat,
    blocks: 40,
    bavail: free,
    bsize: 1024 ** 3,
  }));
  await runs.budget.save('alpha', 'Альфа', {
    reserveGiB: 0,
    projectGiB: 0,
    runGiB: 1,
    revision: 0,
  });

  const a = await runs.begin('one', runId(), 'alpha');

  active.push(a);

  const b = await runs.begin('two', runId(), 'beta');
  let problem;

  active.push(b);
  b.watch((error) => {
    problem = error;
  });
  free = 0;
  await delay(1200);
  assert.equal(problem, undefined);

  free = 30;
  await runs.budget.save('gamma', 'Гамма', {
    reserveGiB: 10,
    projectGiB: 0,
    runGiB: 0,
    revision: 1,
  });

  const c = await runs.begin('three', runId(), 'gamma');

  active.push(c);
  c.watch((error) => {
    problem = error;
  });
  free = 9;
  await waitFor(() => problem);
  assert.equal(problem.code, 'disk-reserve');
});

test('повреждённые настройки бюджета не отключают ограничения', linux, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'storage-invalid-limits-'));
  const state = path.join(root, 'state');
  const limits = path.join(state, 'storage-cleanup');
  const runs = new ChatArtifactRuns(path.join(state, 'chat-artifact-runs'), path.join(root, 'artifacts'));

  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(limits, { recursive: true });
  await fs.writeFile(path.join(limits, 'limits.json'), '{');
  await assert.rejects(runs.budget.settings('alpha', 'Альфа'), {
    name: 'Error',
    code: 'budget-unavailable',
  });
});

test('исчерпание места во время записи останавливает ход и сохраняет файлы', linux, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'storage-stop-'));
  const state = path.join(root, 'state');
  const artifacts = path.join(root, 'artifacts');
  const runs = new ChatArtifactRuns(path.join(state, 'chat-artifact-runs'), artifacts);
  const control = controlledExecutor();
  let free = 20;

  t.after(() => fs.rm(root, { recursive: true, force: true }));
  t.mock.method(fs, 'statfs', async () => ({
    blocks: 40,
    bavail: free,
    bsize: 1024 ** 3,
  }));
  await runs.budget.save('alpha', 'Проект', {
    revision: 0,
    reserveGiB: 10,
    projectGiB: 0,
    runGiB: 0,
  });
  control.executor.workdir = { switch: 'resume', roots: 'multi' };

  const { app, events } = await chatAppFixture(t, {
    root,
    executor: control.executor,
    configOverrides: { dataStateDir: state },
    syntheticPorts: { artifactRuns: runs },
  });
  const id = 'disk-stop-chat';
  const firstTurn = 'storage-first-0001';

  await saveChat(app, id);
  await app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: turnBody(id, firstTurn),
  });

  const [run] = await control.waitForRuns(1);
  const active = (await app.inject('/api/chat/active')).json().active[0];
  const output = path.join(artifacts, 'chat-runs', active.runId, 'data.txt');

  await fs.writeFile(output, 'результат');
  free = 9;
  await waitFor(() => run.options.signal.aborted);
  await waitFor(async () => !(await app.inject('/api/chat/active')).json().active.length);
  assert.equal(await fs.readFile(output, 'utf8'), 'результат');
  assert.equal((await runs.budget.settings('alpha', 'Проект')).reservedBytes, 0);

  const turn = 'storage-second-0002';
  const response = await app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: turnBody(id, turn),
  });

  assert.equal(response.statusCode, 202);
  await waitFor(() => events.some((item) => item.event === 'chat-done' && item.data.turnId === turn));

  const history = await app.inject(`/api/chat/store/chat/${id}`);

  assert.equal(history.statusCode, 200);

  const { messages } = history.json().chat;
  const stopped = messages.find((item) => item.turnId === firstTurn && item.role === 'assistant');
  const refused = messages.find((item) => item.turnId === turn && item.role === 'error');

  assert.equal(stopped?.stopped, true);
  assert.equal(stopped.text, new StorageBudgetError('disk-reserve').message);
  assert.equal(refused?.text, new StorageBudgetError('disk-reserve').message);
  assert.equal(control.runs.length, 1);
  assert.deepEqual(await fs.readdir(path.dirname(path.dirname(output))), [active.runId]);
});

test('граница запуска и проекта проверяется по блокам на диске без удаления файлов', linux, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'storage-blocks-'));
  const artifacts = path.join(root, 'artifacts');
  const runs = new ChatArtifactRuns(path.join(root, 'index'), artifacts);
  const lstat = fs.lstat;
  const large = 1024 ** 3 / 512;

  t.after(() => fs.rm(root, { recursive: true, force: true }));
  t.mock.method(fs, 'statfs', async () => ({
    blocks: 40,
    bavail: 30,
    bsize: 1024 ** 3,
  }));
  t.mock.method(fs, 'lstat', async (file, options) => {
    const stat = await lstat(file, options);

    if (String(file).endsWith('/large.mp4')) {
      stat.blocks = large;
    }

    return stat;
  });

  for (const [revision, reason] of ['run-limit', 'project-limit'].entries()) {
    const project = 'demo-' + revision;

    await runs.budget.save(project, 'Проект', {
      reserveGiB: 0,
      runGiB: revision ? 0 : 1,
      projectGiB: revision ? 1 : 0,
      revision,
    });

    const run = await runs.begin('chat', runId(), project);
    const result = path.join(run.directory, 'large.mp4');
    let problem;

    await fs.writeFile(result, 'результат');
    run.watch((error) => {
      problem = error;
    });
    await waitFor(() => !!problem);
    assert.equal(problem.code, reason);
    await run.finish();
    await fs.access(result);

    if (revision) {
      await assert.rejects(runs.begin('next', runId(), project), { code: 'project-limit' });
    }
  }
});

test('ARTIFACT-RUN: срок от конца хода, занятость, закрепление и старые темы', linux, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'grigdesk-artifact-runs-'));
  const shared = path.join(root, 'shared');
  const index = path.join(root, 'index');
  const runs = new ChatArtifactRuns(index, shared);

  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const completed = await runs.begin('chat', runId(), null);
  const running = await runs.begin('chat', runId(), null);
  const saved = await runs.begin('chat', runId(), null);
  const now = Date.now();
  const expires = now + CHAT_ARTIFACT_RETENTION_MS;

  await fs.writeFile(path.join(saved.directory, '.keep'), '');
  await completed.finish(now);
  await saved.finish(now);
  await fs.mkdir(path.join(shared, 'old-theme'));

  const manual = await cleanupArtifacts({
    root: shared,
    scope: 'artifacts',
    now: expires + CHAT_ARTIFACT_RETENTION_MS,
    dryRun: true,
  });

  assert.equal(manual.entries.find((entry) => entry.path === 'chat-runs').status, 'skipped');
  assert.equal(await new ChatArtifactRuns(index, shared).sweep(expires - 1), 0);
  await fs.access(completed.directory);

  const lock = await acquireDirectoryLock(completed.directory + '.lock', { waitMs: 0 });

  try {
    assert.equal(await runs.sweep(expires), 0);
    await fs.access(completed.directory);
  } finally {
    await lock.release();
  }

  assert.equal(await runs.sweep(expires), 0);
  await assert.rejects(fs.access(completed.directory), { code: 'ENOENT' });
  await fs.access(running.directory);
  await fs.access(saved.directory);
  await fs.access(path.join(shared, 'old-theme'));
  assert.deepEqual(await runs.roots('another-chat'), []);
});

test('ARTIFACT-RUN: замена зарегистрированной папки ссылкой сохраняет цель', linux, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'grigdesk-artifact-link-'));
  const runs = new ChatArtifactRuns(path.join(root, 'index'), path.join(root, 'shared'));
  const outside = path.join(root, 'outside');

  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(outside);

  await assert.rejects(runs.begin('chat', runId(), '../outside'), /формат идентификатора проекта/u);

  const output = await runs.begin('chat', runId(), 'project');
  const now = Date.now();

  await output.finish(now);
  await fs.rename(output.directory, output.directory + '-moved');
  await fs.symlink(outside, output.directory);
  await fs.writeFile(path.join(outside, 'important.txt'), 'Сохранить');

  assert.deepEqual(await runs.roots('chat'), []);
  assert.equal(await runs.sweep(now + CHAT_ARTIFACT_RETENTION_MS), 0);
  assert.equal(await fs.readFile(path.join(outside, 'important.txt'), 'utf8'), 'Сохранить');
});

test('ARTIFACT-RUN: общее хранилище проекта и чтение после удаления рабочей копии', linux, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'grigdesk-project-artifact-'));
  const project = path.join(root, 'project');
  const worktree = path.join(root, 'worktree');
  const state = path.join(root, 'state');
  const artifacts = path.join(root, 'artifacts');
  const runs = new ChatArtifactRuns(path.join(state, 'chat-artifact-runs'), artifacts);
  const control = controlledExecutor();
  const reader = new DocumentReader();

  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(project);
  await fs.mkdir(worktree);
  control.executor.workdir = { switch: 'resume', roots: 'multi' };

  const expired = await runs.begin('artifact-old-chat', runId(), null);

  await expired.finish(Date.now() - CHAT_ARTIFACT_RETENTION_MS - 1000);

  const { app } = await chatAppFixture(t, {
    root,
    executor: control.executor,
    configOverrides: { dataStateDir: state },
    syntheticPorts: { documentReader: reader },
    prefs: {
      projects: {
        'artifact-project': {
          defaultRepoKey: 'main',
          repos: [
            { key: 'main', dir: project },
            { key: 'worktree', dir: worktree },
          ],
        },
      },
    },
  });
  const id = 'artifact-chat';
  const saved = await seedChatFile(app, {
        id,
        modelRef: TEST_MODEL_REF,
        workdir: {
          kind: 'project',
          projectId: 'artifact-project',
          repoKey: 'worktree',
        },
        messages: [],
        createdAt: Date.now(),
      });

  assert.equal(saved.statusCode, 200, saved.body);
  await waitFor(() => fs.access(expired.directory).then(() => false, (error) => error.code === 'ENOENT'));

  const accepted = await app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: turnBody(id, 'artifact-turn-0001', 'Сохрани отчёт'),
  });

  assert.equal(accepted.statusCode, 202, accepted.body);

  const [run] = await control.waitForRuns(1);
  const active = (await app.inject('/api/chat/active')).json().active[0];
  const base = path.join(artifacts, 'chat-runs', 'projects', 'artifact-project');
  const directory = path.join(base, active.runId);
  const frame = path.join(directory, 'frame.png');
  const report = path.join(directory, 'report.md');

  assert.equal(run.options.cwd, worktree);
  assert.ok(run.options.extraDirs.includes(artifacts));
  assert.ok(run.message.includes(directory + '/.'));
  assert.deepEqual(await fs.readdir(project), []);
  assert.deepEqual(await fs.readdir(worktree), []);
  await fs.writeFile(frame, CHAT_IMAGE_FIXTURES.png);
  await fs.writeFile(report, '# Отчёт\n');
  run.release('Готово');
  await waitFor(async () => (await app.inject('/api/chat/active')).json().active.length === 0);

  await fs.rmdir(worktree);

  const response = await app.inject(`/api/chat/${id}/image?path=${encodeURIComponent(frame)}`);

  assert.equal(response.statusCode, 200, response.body);
  assert.deepEqual(response.rawPayload, CHAT_IMAGE_FIXTURES.png);

  const resolved = await reader.resolveAbsolute(report, `chat:${id}`);

  assert.equal(resolved.ref.source, `chat:${id}:${active.runId}`);
  assert.equal((await reader.read(resolved.ref)).content, '# Отчёт\n');
});

test('ротация сохраняет ссылку из вытесненного блока длинного хода', linux, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'history-artifact-'));
  const artifacts = path.join(root, 'artifacts');
  const index = path.join(root, 'index');
  const runs = new ChatArtifactRuns(index, artifacts);
  const control = controlledExecutor();

  t.after(() => fs.rm(root, { recursive: true, force: true }));
  control.executor.workdir = { switch: 'resume', roots: 'multi' };

  const { app } = await chatAppFixture(t, {
    root,
    executor: control.executor,
    syntheticPorts: { artifactRuns: runs },
  });
  const id = 'artifact-history';

  await saveChat(app, id);

  const accepted = await app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: turnBody(id, 'artifact-history-turn'),
  });

  assert.equal(accepted.statusCode, 202);

  const [run] = await control.waitForRuns(1);
  const active = (await app.inject('/api/chat/active')).json().active[0];
  const file = path.join(artifacts, 'chat-runs', active.runId, 'tmp', 'report.txt');
  const link = '[Отчёт](' + file + ')';

  await fs.writeFile(file, 'результат');

  // Между начальной страницей и коротким хвостом закрытые блоки уже живут в SQLite.
  for (let i = 0; i < 100; i++) {
    await run.options.onAssistantMessage({
      assistantMessageId: 'published-' + i,
      text: i === 55 ? link : 'Блок ' + i,
      sourceRevision: 1,
      complete: true,
    });
  }

  run.release('Готово');
  await waitFor(async () => !(await app.inject('/api/chat/active')).json().active.length);

  const { chat } = (await app.inject('/api/chat/store/chat/' + id)).json();

  assert.ok(chat.messages.some((message) => message.text === link));

  // После перезапуска реестр защищает запуск со ссылкой, соседний подлежит очистке.
  const neighbor = await runs.begin(id, runId(), null, { environment: 'other' });
  const unused = path.join(neighbor.directory, 'tmp', 'other.txt');

  await fs.writeFile(unused, 'временный');
  await neighbor.finish();

  const restarted = new ChatArtifactRuns(index, artifacts);

  assert.equal(await restarted.sweep(Date.now() + 2 * 86400000), 0);
  await assert.rejects(fs.stat(unused), { code: 'ENOENT' });
  assert.equal(await fs.readFile(file, 'utf8'), 'результат');
});

test('предупреждение о крупном ходе не останавливает его, жёсткая квота включает кэш', linux, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'storage-warning-'));
  const runs = new ChatArtifactRuns(path.join(root, 'index'), path.join(root, 'artifacts'));
  const lstat = fs.lstat;

  t.after(() => fs.rm(root, { recursive: true, force: true }));
  t.mock.method(fs, 'statfs', async () => ({
    blocks: 40,
    bavail: 30,
    bsize: 1024 ** 3,
  }));
  t.mock.method(fs, 'lstat', async (file, options) => {
    const stat = await lstat(file, options);

    if (String(file).endsWith('/large.bin')) {
      stat.blocks = 10 * 1024 ** 3 / 512;
    }

    return stat;
  });

  const context = { environment: 'node' };
  const run = await runs.begin('chat', runId(), 'alpha', context);
  const warnings = [];
  const problems = [];

  await fs.writeFile(path.join(run.directory, 'tmp', 'large.bin'), 'временные данные');
  run.watch((problem) => problems.push(problem), (limit) => warnings.push(limit));
  await waitFor(() => warnings.length > 0);
  assert.deepEqual(warnings, [10]);
  assert.deepEqual(problems, []);
  await run.finish();

  const { limits } = await runs.budget.settings('alpha', 'Проект');

  await runs.budget.save('alpha', 'Проект', { ...limits, runGiB: 1 });

  const limited = await runs.begin('chat', runId(), 'alpha', context);

  assert.equal(limited.cache, path.join(limited.directory, 'cache'));
  await fs.writeFile(path.join(limited.cache, 'large.bin'), 'кэш');
  limited.watch((problem) => problems.push(problem));
  await waitFor(() => problems.length > 0);
  assert.equal(problems[0].code, 'run-limit');
  await limited.finish();
});
