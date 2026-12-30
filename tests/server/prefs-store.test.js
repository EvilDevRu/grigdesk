// Хранилище общих настроек GrigDesk: запись обязана быть fail-closed, а чтение — fail-soft.
//
// Файл настроек один на всю установку: в нём лежат и паспорта проектов, и выбор человека.
// Пока запись поверх нечитаемого файла считалась нормой, одна порча тихо превращала
// настройки в умолчания и затирала всё, чего человек не подтверждал заново.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PrefsStore, PrefsCorruptedError } from '../../server/src/lib/prefsStore.ts';
import { SPEECH_DEFAULTS } from '../../server/src/lib/speechSettings.ts';
import settingsModule from '../../server/src/modules/settings/index.ts';

const defaultTitle = {
  enabled: true,
  modelRef: null,
  effort: '',
  speed: '',
};

async function withPrefs(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'grigdesk-prefs-store-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const prefsPath = path.join(dir, 'prefs.json');
  return { dir, prefsPath, prefs: new PrefsStore({ prefsPath }) };
}

test('write при отсутствующем файле создаёт его патчем поверх DEFAULTS', async (t) => {
  const { prefs, prefsPath } = await withPrefs(t);

  prefs.write({ showAllModels: true });
  assert.equal(JSON.parse(await readFile(prefsPath, 'utf8')).showAllModels, true);
  assert.equal(prefs.readStored().showAllModels, true);
});

test('write отклоняет запись при нечитаемом файле и не трогает файл', async (t) => {
  const { dir, prefs, prefsPath } = await withPrefs(t);
  const broken = '{"speech":';

  await writeFile(prefsPath, broken, 'utf8');
  assert.throws(() => prefs.write({ showAllModels: true }), PrefsCorruptedError);
  assert.equal(await readFile(prefsPath, 'utf8'), broken);
  assert.deepEqual((await readdir(dir)).sort(), ['prefs.json']);
});

test('write отклоняет запись, если в файле не объект', async (t) => {
  const { prefs, prefsPath } = await withPrefs(t);

  for (const content of ['[]', '"x"', 'null']) {
    await writeFile(prefsPath, content, 'utf8');
    assert.throws(
      () => prefs.write({ showAllModels: true }),
      PrefsCorruptedError,
      `содержимое ${content} обязано отклоняться`,
    );
    assert.equal(await readFile(prefsPath, 'utf8'), content);
  }
});

test('readStored бросает PrefsCorruptedError для не-объекта и SyntaxError для битого JSON', async (t) => {
  const { prefs, prefsPath } = await withPrefs(t);

  await writeFile(prefsPath, '[]', 'utf8');
  assert.throws(() => prefs.readStored(), PrefsCorruptedError);

  await writeFile(prefsPath, '{"speech":', 'utf8');
  assert.throws(() => prefs.readStored(), SyntaxError);
});

test('read остаётся fail-soft', async (t) => {
  const { prefs, prefsPath } = await withPrefs(t);

  await writeFile(prefsPath, '{"speech":', 'utf8');
  assert.deepEqual(prefs.read().speech, SPEECH_DEFAULTS);
  assert.equal(prefs.read().showAllModels, false);

  await writeFile(prefsPath, '[]', 'utf8');
  assert.deepEqual(prefs.read().speech, SPEECH_DEFAULTS);
});

test('write сохраняет projectsMeta целиком', async (t) => {
  const { prefs } = await withPrefs(t);
  const projectsMeta = {
    schemaVersion: 1,
    migratedAt: '2026-09-22T10:00:00.000Z',
    tombstones: { old: { deletedAt: '2026-09-22T09:00:00.000Z', revision: 3 } },
  };

  prefs.write({ projectsMeta });
  assert.deepEqual(prefs.readStored().projectsMeta, projectsMeta);
  assert.deepEqual(prefs.read().projectsMeta, projectsMeta);
});

test('read даёт projectsMeta по умолчанию: schemaVersion 0, tombstones {}', async (t) => {
  const { prefs } = await withPrefs(t);

  assert.deepEqual(prefs.read().projectsMeta, {
    schemaVersion: 0,
    migratedAt: null,
    tombstones: {},
  });
  assert.deepEqual(prefs.readStored(), {});
});

test('LO-06: запись удаляет старые режимы доступа и сохраняет соседние prefs', async (t) => {
  const { prefs, prefsPath } = await withPrefs(t);
  const original = {
    accessLocalHttps: true,
    accessGateway: true,
    runSilenceWindow: 600,
    legacyExample: { enabled: true },
    speech: { language: 'en', _revision: 'synthetic-revision' },
  };

  await writeFile(prefsPath, JSON.stringify(original));
  assert.deepEqual(prefs.readStored(), original);

  for (const patch of [
    { runSilenceWindow: 700 },
    { accessLocalHttps: true, accessGateway: true },
  ]) {
    const view = prefs.read();

    assert.equal(view.runSilenceWindow, patch.runSilenceWindow === 700 ? 600 : 700);
    assert.equal(Object.hasOwn(view, 'accessLocalHttps'), false);
    assert.equal(Object.hasOwn(view, 'accessGateway'), false);
    assert.deepEqual(view.legacyExample, { enabled: true });

    const written = prefs.write(patch);
    const stored = JSON.parse(await readFile(prefsPath, 'utf8'));

    assert.equal(Object.hasOwn(written, 'accessLocalHttps'), false);
    assert.equal(Object.hasOwn(written, 'accessGateway'), false);
    assert.equal(Object.hasOwn(stored, 'accessLocalHttps'), false);
    assert.equal(Object.hasOwn(stored, 'accessGateway'), false);
    assert.equal(stored.runSilenceWindow, 700);
    assert.deepEqual(stored.legacyExample, { enabled: true });
    assert.equal(stored.speech._revision, 'synthetic-revision');
  }
});

test('P1: автообновление квот по умолчанию выключено и сохраняется', async (t) => {
  const { prefs, prefsPath } = await withPrefs(t);

  assert.equal(prefs.read().providerUsageAutoRefresh, false);
  prefs.write({ showAllModels: true });
  assert.equal(prefs.read().providerUsageAutoRefresh, false);
  prefs.write({ providerUsageAutoRefresh: true });

  const restored = new PrefsStore({ prefsPath });

  assert.equal(restored.read().providerUsageAutoRefresh, true);
  assert.equal(restored.read().providerUsagePolicyRevision, 1);
  restored.write({ providerUsageAutoRefresh: true });
  assert.equal(restored.read().providerUsagePolicyRevision, 1);
  restored.write({ providerUsageAutoRefresh: false });
  assert.equal(prefs.read().providerUsageAutoRefresh, false);
  assert.equal(prefs.read().providerUsagePolicyRevision, 2);
  assert.equal(prefs.read().showAllModels, true);
});

test('Сжатие ответов включено по умолчанию и выключается только явным false', async (t) => {
  const { prefs, prefsPath } = await withPrefs(t);

  assert.equal(prefs.read().httpCompression, true);

  prefs.write({ httpCompression: false });
  assert.equal(prefs.read().httpCompression, false);
  assert.equal(new PrefsStore({ prefsPath }).read().httpCompression, false, 'выбор переживает перезапуск');

  await writeFile(prefsPath, JSON.stringify({ httpCompression: 'off' }));
  assert.equal(prefs.read().httpCompression, true, 'нечётное значение в файле не гасит настройку');
});

test('модель заголовков и её параметры переживают отключение и сбрасываются при смене', async (t) => {
  const { prefs } = await withPrefs(t);
  const modelRef = { provider: 'engine', model: 'group/model:2' };
  const selected = {
    modelRef,
    effort: 'medium',
    speed: 'fast',
  };

  assert.deepEqual(prefs.read().chatTitle, defaultTitle);
  prefs.write({ chatTitle: selected });
  prefs.write({ chatTitle: { enabled: false } });
  assert.deepEqual(prefs.read().chatTitle, { ...selected, enabled: false });

  for (const patch of [{ speed: 'other' }, { effort: 'a b' }, { enabled: 'true' },
    { modelRef: {} }, { modelRef: null, effort: 'high' }, { unexpected: 'text' }]) {
    assert.throws(() => prefs.write({ chatTitle: patch }), /модель, усилие и скорость/);
    assert.equal(prefs.read().chatTitle.speed, 'fast');
  }

  prefs.write({ chatTitle: { modelRef: null, enabled: true } });
  assert.deepEqual(prefs.read().chatTitle, defaultTitle);
});

test('API настроек отдаёт выбор названий и отклоняет ошибку до записи соседних полей', async (t) => {
  const { prefs, prefsPath } = await withPrefs(t);
  const Fastify = createRequire(new URL('../../server/package.json', import.meta.url))('fastify');
  const app = Fastify({ logger: false });
  const url = '/api/settings/prefs';
  const post = (payload) => app.inject({
    method: 'POST',
    url,
    payload,
  });
  const chatTitle = {
    modelRef: { provider: 'fixture', model: 'group/model:2' },
    speed: 'fast',
    effort: 'high',
  };

  t.after(() => app.close());
  await app.register(settingsModule, { prefs, factoryDebug: {} });
  assert.deepEqual((await app.inject(url)).json().chatTitle, defaultTitle);

  const selected = await post({ chatTitle });

  assert.equal(selected.statusCode, 200, selected.body);
  assert.deepEqual(selected.json().chatTitle, { ...chatTitle, enabled: true });
  assert.equal((await post({ chatTitle: { enabled: false } })).statusCode, 200);

  const before = await readFile(prefsPath, 'utf8');
  const invalid = await post({ chatTitle: { speed: 'turbo' }, showAllModels: true });

  assert.equal(invalid.statusCode, 400);
  assert.equal(invalid.json().error, 'bad_preference');
  assert.equal(await readFile(prefsPath, 'utf8'), before);
  assert.deepEqual(new PrefsStore({ prefsPath }).read().chatTitle, { ...chatTitle, enabled: false });
});

test('API арбитра разделяет права на переходы и публикацию и запускает обход', async (t) => {
  const { prefs, prefsPath } = await withPrefs(t);
  const Fastify = createRequire(new URL('../../server/package.json', import.meta.url))('fastify');
  const app = Fastify({ logger: false });
  const url = '/api/settings/prefs';
  const events = [];
  const legacy = {
    modelRef: { provider: 'fixture', model: 'review' },
    effort: 'high',
    auto: true,
  };

  t.after(() => app.close());
  await writeFile(prefsPath, JSON.stringify({ arbiter: legacy }));
  app.decorate('sse', {
    broadcast: (name, data) => events.push([name, data, prefs.read().arbiter.autoGates]),
  });
  await app.register(settingsModule, { prefs, factoryDebug: {} });
  assert.deepEqual((await app.inject(url)).json().arbiter, {
    ...legacy,
    speed: '',
    autoApply: false,
    autoGates: false,
    autoPublish: false,
  });

  const modes = [[false, false, true], [true, true, false], [true, true, true]];

  for (const [auto, autoApply, autoGates] of modes) {
    const arbiter = {
      ...legacy,
      speed: 'ultrafast',
      auto,
      autoApply,
      autoGates,
      autoPublish: autoApply && autoGates,
    };
    const response = await app.inject({
      method: 'POST',
      url,
      payload: { arbiter },
    });

    assert.equal(response.statusCode, 200, response.body);
    assert.deepEqual(response.json().arbiter, arbiter);
    assert.deepEqual(new PrefsStore({ prefsPath }).read().arbiter, arbiter);
    assert.deepEqual(events.at(-1), ['arbiter-settings', {}, autoGates]);
  }

  const updated = await app.inject({
    method: 'POST',
    url,
    payload: { arbiter: { autoGates: false } },
  });

  assert.equal(updated.statusCode, 200);
  assert.deepEqual(updated.json().arbiter, {
    ...legacy,
    speed: 'ultrafast',
    autoApply: true,
    autoGates: false,
    autoPublish: true,
  });
  assert.deepEqual(prefs.write({ arbiter: legacy }).arbiter, updated.json().arbiter);

  for (const speed of [true, null, 'priority', 'turbo']) {
    const invalid = await app.inject({
      method: 'POST',
      url,
      payload: { arbiter: { speed, auto: false } },
    });

    assert.equal(invalid.statusCode, 400);
    assert.deepEqual(prefs.read().arbiter, updated.json().arbiter);
  }

  const modelRef = { provider: 'fixture', model: 'other' };
  const changed = prefs.write({ arbiter: { modelRef } }).arbiter;

  assert.deepEqual(changed, {
    ...updated.json().arbiter,
    modelRef,
    effort: '',
    speed: '',
  });
  assert.equal(prefs.write({ arbiter: { speed: 'standard' } }).arbiter.speed, 'standard');
  assert.equal(prefs.write({ arbiter: { modelRef: null } }).arbiter.speed, '');
  assert.throws(() => prefs.write({ arbiter: { speed: 'fast' } }), /скорость арбитра/);
});
