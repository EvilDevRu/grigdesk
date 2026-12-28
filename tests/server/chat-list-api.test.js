import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

import { IN_TURN_PAGE_LIMIT } from '../../shared/chat/chatInTurnContracts.ts';
import { ChatHistoryStore } from '../../server/src/lib/chat/historyStore.ts';
import { ChatTurnLedger } from '../../server/src/lib/chat/turnLedger.ts';
import {
  assertLight,
  chatPath,
  headsOf,
  jsonRequest,
  listFixture,
  readChat,
  sampleChat,
  versionsOf,
  writeChat,
} from './helpers/chat-list.js';

const LIST = '/api/chat/store/list';

const CHANGES = '/api/chat/store/changes';

const SEARCH = '/api/chat/store/search';
const execute = promisify(execFile);

/**
 * Отдельный экземпляр имитирует рестарт с тем же синтетическим реестром моделей.
 * Он не разделяет ни шапки, ни результаты поиска с первым процессом.
 */
function restartedHistory(fixture, registry = { 'test-provider': [{ id: 'test-model', efforts: [] }] }) {
  return new ChatHistoryStore({
    chatsDir: fixture.config.chatsDir,
    registryProvider: async () => registry,
  });
}

test('LIST-HEADS: тысяча строк без истории и тел вложений', async (t) => {

  const chats = Array.from({ length: 1000 }, (_, index) => sampleChat(`catalog-${index}`, {
    archived: index % 2 === 1,
    title: `Название ${index}`,
    purpose: 'general',
    taskId: '12345',
    logicalIdentity: 'general:12345',
    unread: true,
    closedAt: 300,
    draft: index === 0 ? '**Черновик**'.repeat(200) : '',
    draftAttachments: index === 1 ? [{
      name: 'план.txt',
      data: 'СЕКРЕТНОЕ ТЕЛО',
    }] : [],
  }));

  // Превью берётся из последней реплики, даже если она пустая.
  // Общая фикстура оставляет предыдущий ответ для проверки этого приоритета.
  chats[4].messages.push({
    role: 'assistant',
    text: '',
  });
  chats[5].messages.push({
    role: 'user',
    text: 'Вопрос',
  });
  chats[6].messages.push({
    role: 'error',
    text: 'Отказ',
  });

  const fixture = await listFixture(t, chats);

  const data = await jsonRequest(fixture.app, 'GET', LIST);

  assert.equal(data.listProtocol, 1);
  assert.equal(data.sessions.length, 500);
  assert.equal(data.archived.length, 500);
  assertLight(data);
  assert.equal(JSON.stringify(data).includes('СЕКРЕТНОЕ ТЕЛО'), false);

  for (const expected of chats) {

    const head = headsOf(data).find((entry) => entry.id === expected.id);

    for (const key of ['title', 'purpose', 'taskId', 'logicalIdentity', 'model', 'modelRef',
      'unread', 'archived', 'createdAt', 'updatedAt', 'revision']) {
      assert.deepEqual(head[key], expected[key], `${expected.id}.${key}`);
    }

    assert.equal(typeof head.version, 'string');
    assert.ok(head.version.length > 0);
    assert.equal(head.hasContent, true);
    assert.equal(head.previewSource.length <= 1024, true);
    assert.equal('draft' in head, false);
  }

  const byId = new Map(headsOf(data).map((head) => [head.id, head]));

  assert.equal(byId.get('catalog-0').previewSource, chats[0].draft.slice(0, 1024));
  assert.equal(byId.get('catalog-0').messagePreview, 'Ответ');
  assert.equal(byId.get('catalog-1').messagePreview, 'Ответ');
  assert.equal(byId.get('catalog-2').messagePreview, undefined);
  assert.ok(JSON.stringify(byId.get('catalog-3').lastReply).length < 400);
  assert.equal(JSON.stringify(data).includes('ХВОСТ'), false);
  assert.equal(byId.get('catalog-4').previewSource, '');
  assert.equal(byId.get('catalog-4').hasContent, true);
  assert.equal(byId.get('catalog-5').previewSource, 'Ты: Вопрос');
  assert.equal(byId.get('catalog-6').previewSource, '⚠ Отказ');
  assert.equal(data.sessions.find((head) => head.id === 'catalog-0').hasDraft, true);
  assert.equal(data.archived.find((head) => head.id === 'catalog-1').previewSource, '📎 план.txt');

  const head = (await jsonRequest(fixture.app, 'GET', '/api/chat/store/head/catalog-2')).head;

  const detail = await jsonRequest(fixture.app, 'GET', '/api/chat/store/chat/catalog-2');

  assert.equal(head.previewSource, 'Ответ');
  assert.equal(head.version, detail.version);
  assert.ok(JSON.stringify(head.lastReply).length < 400);
  assert.deepEqual(detail.chat.messages, chats[2].messages);
});

test('LIST-CACHE: неизменные JSON не читаются, изменённый читается один раз', async (t) => {

  const chats = [sampleChat('cached-one'), sampleChat('cached-two')];

  const fixture = await listFixture(t, chats);

  const initial = await jsonRequest(fixture.app, 'GET', LIST);

  const reads = t.mock.method(fs, 'readFile');

  const countReads = () => reads.mock.calls.filter((call) =>
    chats.some((chat) => String(call.arguments[0]) === chatPath(fixture, chat))).length;

  await jsonRequest(fixture.app, 'GET', LIST);
  await jsonRequest(fixture.app, 'POST', CHANGES, { known: versionsOf(initial) });
  assert.equal(countReads(), 0);
  await writeChat(fixture, {
    ...chats[0],
    title: 'Изменённое название длиннее',
  });

  const delta = await jsonRequest(fixture.app, 'POST', CHANGES, { known: versionsOf(initial) });

  assert.equal(countReads(), 1);
  assert.deepEqual(headsOf(delta).map((head) => head.id), [chats[0].id]);
});

test('LIST-POINT: карточка проверяет только свой файл, внешняя запись меняет ревизию', async (t) => {
  const chats = [sampleChat('point-one'), sampleChat('point-two')];
  const fixture = await listFixture(t, chats);
  const initial = await jsonRequest(fixture.app, 'GET', LIST);
  const watched = new Set(chats.map((chat) => chatPath(fixture, chat)));
  const stats = t.mock.method(fs, 'stat');
  const route = '/api/chat/store/head/point-one';

  await jsonRequest(fixture.app, 'GET', route);
  assert.deepEqual(stats.mock.calls.flatMap(({ arguments: [file] }) =>
    watched.has(String(file)) ? [file] : []), [chatPath(fixture, chats[0])]);

  await execute(process.execPath, ['--eval', [
    'const fs = require("node:fs");',
    'const file = process.argv[1];',
    'const chat = JSON.parse(fs.readFileSync(file, "utf8"));',
    'chat.title = "Внешняя правка";',
    'const temp = file + ".tmp";',
    'fs.writeFileSync(temp, JSON.stringify(chat));',
    'fs.renameSync(temp, file);',
  ].join('\n'), chatPath(fixture, chats[0])]);

  const delta = await jsonRequest(fixture.app, 'POST', CHANGES, { known: versionsOf(initial) });
  const revised = (await jsonRequest(fixture.app, 'GET', route)).head;

  assert.deepEqual(delta.sessions.map(({ id }) => id), [chats[0].id]);
  assert.equal(revised.title, 'Внешняя правка');
  assert.equal(delta.sessions[0].version, revised.version);
  assert.ok(delta.summary.sequence > initial.summary.sequence);
});

test('готовый чат и его шапка доступны до завершения прогрева каталога', async (t) => {
  const registry = Promise.withResolvers();
  const chat = sampleChat('point-first', {
    model: undefined,
    modelRef: undefined,
    schema: 2,
    surface: 'chats',
    modelRefState: { state: 'missing_model' },
    sessionBindingState: { state: 'none' },
  });
  const fixture = await listFixture(t, [chat], {
    modelsRegistry: () => registry.promise,
  });

  try {
    const requests = Promise.all([
      jsonRequest(fixture.app, 'GET', '/api/chat/store/chat/point-first?window=1'),
      jsonRequest(fixture.app, 'GET', '/api/chat/store/head/point-first'),
    ]);
    const responses = await Promise.race([requests, delay(1500, null, { ref: false })]);

    assert.ok(responses, 'адресные запросы не ждут удержанный реестр');
    assert.equal(responses[0].chat.id, chat.id);
    assert.equal(responses[1].head.version, responses[0].version);
  } finally {
    registry.resolve({});
  }
});

test('LIST-DELTA: версии переживают равные даты, архив, удаление и рестарт', async (t) => {

  const one = sampleChat('delta-one');

  const two = sampleChat('delta-two');

  const fixture = await listFixture(t, [one, two]);

  const initial = await jsonRequest(fixture.app, 'GET', LIST);

  const known = versionsOf(initial);

  // Внешняя правка сохраняет уже мигрированную запись и её служебные поля.
  // Иначе следующий старт закономерно меняет байты старого формата и его digest.
  const savedOne = await readChat(fixture, one);

  await writeChat(fixture, {
    ...savedOne,
    title: 'Правка без изменения времени',
    archived: true,
  });
  await fs.rm(chatPath(fixture, two));
  // Новая запись уже в серверной нормализованной форме: рестарт не должен
  // менять байты и, следом, digest (так же делает серверный автор ленты).
  await writeChat(fixture, {
    ...sampleChat('delta-new'),
    schema: 2,
    surface: 'chats',
    modelRefState: { state: 'resolved' },
    sessionBindingState: { state: 'none' },
  });

  const delta = await jsonRequest(fixture.app, 'POST', CHANGES, { known });

  assert.deepEqual(delta.gone, [two.id]);
  assert.deepEqual(delta.sessions.map((head) => head.id), ['delta-new']);
  assert.deepEqual(delta.archived.map((head) => head.id), [one.id]);
  assert.notEqual(delta.archived[0].version, known[one.id]);
  await writeChat(fixture, {
    ...savedOne,
    title: 'Возвращён без новой даты',
  });

  const restored = await jsonRequest(fixture.app, 'POST', CHANGES, {
    known: {
      ...known,
      ...versionsOf(delta),
    },
  });

  assert.deepEqual(restored.sessions.map((head) => head.id), [one.id]);

  const current = await jsonRequest(fixture.app, 'GET', LIST);

  await fixture.app.close();

  const restarted = await listFixture(t, [], { root: fixture.root });

  // Первый читатель после рестарта доканчивает миграцию внешнего файла
  // (writeChat сеет JSON напрямую), второй сверяется уже по серверным байтам.
  await jsonRequest(restarted.app, 'GET', LIST);

  const after = await jsonRequest(restarted.app, 'GET', LIST);
  const empty = await jsonRequest(restarted.app, 'POST', CHANGES, { known: versionsOf(after) });

  assert.deepEqual(headsOf(empty), []);
  assert.deepEqual(empty.gone, []);

  // versionsOf(after) стабилен: дельта на том же known не приносит изменений,
  // а удалённый чат из каталога исчез.
  const again = await jsonRequest(restarted.app, 'POST', CHANGES, { known: versionsOf(after) });

  assert.deepEqual(headsOf(again), []);
  assert.equal(two.id in versionsOf(after), false);
});

test('LIST-PERSISTENT: рестарт сверяет stat, реестр и изменённые файлы', async (t) => {
  const chats = [sampleChat('persist-one', { effort: 'high', mode: 'plan' }), sampleChat('persist-two')];
  const fixture = await listFixture(t, chats);
  const initial = await jsonRequest(fixture.app, 'GET', LIST);

  await fixture.app.close();

  const reads = t.mock.method(fs, 'readFile');
  const chatReads = () => reads.mock.calls.filter((call) =>
    chats.some((chat) => String(call.arguments[0]) === chatPath(fixture, chat))).length;

  assert.deepEqual(await restartedHistory(fixture).webHeads(), headsOf(initial));
  assert.equal(chatReads(), 0, 'неизменный каталог не читает истории после рестарта');
  await restartedHistory(fixture, {
    'test-provider': [{ id: 'test-model', efforts: ['high'] }],
  }).prepareWeb();
  assert.equal(chatReads(), 0, 'динамические усилия модели не влияют на миграцию чатов');

  const writing = restartedHistory(fixture);

  await writing.patchExecution(chats[1].id, (current) => ({ ...current, title: 'После записи' }));
  await writing.webHeads();

  const afterWrite = chatReads();

  await restartedHistory(fixture).webHeads();
  assert.equal(chatReads(), afterWrite, 'нормализованная запись тоже прогревает кэш следующего процесса');

  const chat = await readChat(fixture, chats[0]);
  const before = await fs.stat(chatPath(fixture, chat));

  await writeChat(fixture, { ...chat, title: 'Название' });
  await fs.utimes(chatPath(fixture, chat), before.atimeMs / 1000, before.mtimeMs / 1000);
  assert.equal((await fs.stat(chatPath(fixture, chat))).size, before.size);

  const baseline = chatReads();
  const changed = await restartedHistory(fixture).webHeads();

  assert.equal(chatReads() - baseline, 1, 'перечитывается только изменённый файл');
  assert.equal(changed.find((head) => head.id === chat.id).title, 'Название');

  const migrationReads = chatReads();

  await restartedHistory(fixture, {}).prepareWeb();
  assert.equal(chatReads() - migrationReads, 2, 'смена реестра повторяет прежнюю миграцию');
  assert.equal((await readChat(fixture, chats[1])).modelRefState.state, 'unknown_provider');
});

test('LIST-PERSISTENT-BAD: битый, чужой и неподдерживаемый кэш перестраивается', async (t) => {
  const chat = sampleChat('cache-rebuild');
  const fixture = await listFixture(t, [chat]);
  const initial = await jsonRequest(fixture.app, 'GET', LIST);

  await fixture.app.close();

  const file = path.join(fixture.config.chatsDir, '.web-heads.json');
  const original = JSON.parse(await fs.readFile(file, 'utf8'));
  const brokenEntries = JSON.stringify({
    [chat.id]: { file: '../../escape.json' },
  });
  const invalidShape = JSON.parse(original.entries);

  invalidShape[chat.id].web.lastReply = { key: 17, text: null };

  const invalidEntries = JSON.stringify(invalidShape);
  const variants = [
    '{',
    JSON.stringify({ ...original, root: '/other-catalog' }),
    JSON.stringify({ ...original, format: 999 }),
    JSON.stringify({ ...original, digest: 'broken' }),
    JSON.stringify({
      ...original,
      entries: brokenEntries,
      digest: createHash('sha256').update(brokenEntries).digest('hex'),
    }),
    JSON.stringify({
      ...original,
      entries: invalidEntries,
      digest: createHash('sha256').update(invalidEntries).digest('hex'),
    }),
  ];

  for (const variant of variants) {
    await fs.writeFile(file, variant);

    const heads = await restartedHistory(fixture).webHeads();

    assert.deepEqual(heads, headsOf(initial));
    assertLight(heads);
    assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
    assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).format, 3);
  }
});

test('LIST-PERSISTENT-WRITE: отказ записи производного кэша не закрывает историю', async (t) => {
  const fixture = await listFixture(t, [sampleChat('cache-write-failed')]);
  const initial = await jsonRequest(fixture.app, 'GET', LIST);

  await fixture.app.close();
  await fs.unlink(path.join(fixture.config.chatsDir, '.web-heads.json'));

  const write = fs.writeFile.bind(fs);

  t.mock.method(fs, 'writeFile', async (file, ...args) => {
    if (path.basename(String(file)).startsWith('.web-heads.json.')) {
      throw Object.assign(new Error('Кэш недоступен для записи'), { code: 'EACCES' });
    }

    return write(file, ...args);
  });

  assert.deepEqual(await restartedHistory(fixture).webHeads(), headsOf(initial));
});

test('LIST-WORKTREE: занятость папки переживает перезапуск, путь не выходит в список', async (t) => {
  const root = '/work/features/sidebar';
  const workdir = {
    kind: 'project',
    projectId: 'demo',
    repoKey: 'main',
    worktreePath: root,
  };
  const chats = [
    sampleChat('linked-1', { workdir }),
    sampleChat('linked-2', { workdir: { kind: 'path', path: root } }),
    sampleChat('linked-3', { workdir, archived: true }),
    sampleChat('linked-4'),
  ];
  const fixture = await listFixture(t);

  await fixture.app.close();

  for (const chat of chats) {
    await writeChat(fixture, chat);
  }

  for (const store of [restartedHistory(fixture), restartedHistory(fixture)]) {
    const counts = await store.worktreeChats([root, root + '-other']);

    assert.equal(counts.get(root), 2);
    assert.equal(counts.get(root + '-other'), 0);
    assert.equal(JSON.stringify(await store.webHeads()).includes(root), false);
  }
});

test('LIST-RECOVERY: шапки выбирают только незавершённые переходы и seedClaim', async (t) => {
  const chats = [
    sampleChat('recovery-none'),
    sampleChat('recovery-done', { workdirState: { transition: { phase: 'done' } } }),
    sampleChat('recovery-ready', { workdirState: { transition: { phase: 'ready' } } }),
    sampleChat('recovery-claim', { workdirState: { seedClaim: { id: 'claim' } } }),
  ];
  // Эта проверка выбирает кандидатов до вызова recover, который меняет durable фазы.
  // Файлы принадлежат фикстуре, а подготовка отдельного store не запускает recovery.
  const fixture = await listFixture(t);

  await fixture.app.close();

  for (const chat of chats) {
    await writeChat(fixture, chat);
  }

  const history = restartedHistory(fixture);

  assert.deepEqual((await history.workdirRecoveryIds()).sort(), ['recovery-claim', 'recovery-ready']);
  assert.deepEqual((await restartedHistory(fixture).workdirRecoveryIds()).sort(),
    ['recovery-claim', 'recovery-ready']);
});

test('LIST-PREPARATION: запрос ожидания разрешений отвечает до окончания прогрева', {
  timeout: 5000,
}, async (t) => {
  const registry = Promise.withResolvers();

  t.after(() => registry.resolve({}));

  const fixture = await listFixture(t, [], { modelsRegistry: () => registry.promise });
  const waiting = await jsonRequest(fixture.app, 'GET', '/api/chat/waiting');

  assert.deepEqual(waiting.waiting, []);
  registry.resolve({});
  await jsonRequest(fixture.app, 'GET', LIST);
});

test('SEARCH-CONTRACT: весь текст, первое совпадение и отдельный архив', async (t) => {

  const longText = 'а'.repeat(1500) + ' Найди Здесь ' + 'б'.repeat(200);

  const chats = [
    sampleChat('search-title', {
      title: 'НАЙДИ ЗДЕСЬ',
      messages: [],
    }),
    sampleChat('search-text', { messages: [
      {
        role: 'user',
        text: longText,
      },
      {
        role: 'assistant',
        text: 'Второе Найди Здесь',
      },
    ] }),
    sampleChat('search-archive', {
      archived: true,
      title: 'Найди Здесь',
    }),
  ];

  const fixture = await listFixture(t, chats);

  for (const archived of [0, 1]) {

    const query = encodeURIComponent('  НаЙдИ ЗдЕсЬ  ');

    const data = await jsonRequest(fixture.app, 'GET', `${SEARCH}?q=${query}&archived=${archived}`);

    assertLight(data);
    assert.deepEqual(data.matches.map((match) => match.id).sort(), archived
      ? ['search-archive'] : ['search-text', 'search-title']);

    if (!archived) {

      const index = longText.toLowerCase().indexOf('найди здесь');

      assert.equal(data.matches.find((match) => match.id === 'search-text').snippetSource,
        '…' + longText.slice(index - 24, index + 72));
      assert.equal(data.matches.find((match) => match.id === 'search-title').snippetSource, '');
    }
  }

  for (const query of ['', '   ', 'такого нет']) {

    const data = await jsonRequest(fixture.app, 'GET', `${SEARCH}?q=${encodeURIComponent(query)}&archived=0`);

    assert.deepEqual(data.matches, []);
  }
});

test('SEARCH-CACHE: новые запросы используют тексты, правка и удаление инвалидируют кэш', async (t) => {
  const chat = sampleChat('search-cached', {
    messages: [{ role: 'user', text: 'Первый ТоКен' }],
  });
  const fixture = await listFixture(t, [chat, sampleChat('search-unchanged')]);
  const search = (query, archived = 0) => jsonRequest(fixture.app, 'GET',
    `${SEARCH}?q=${encodeURIComponent(query)}&archived=${archived}`);
  const first = await search('токен');
  const reads = t.mock.method(fs, 'readFile');
  const chatReads = () => reads.mock.calls.filter((call) =>
    /^search-(cached|unchanged)\.json$/.test(path.basename(String(call.arguments[0])))).length;

  assert.deepEqual(await search('токен'), first);
  assert.equal((await search('первый')).matches[0].snippetSource, 'Первый ТоКен');
  assert.equal(chatReads(), 0, 'кэш повторно используется также другим запросом');

  const current = await readChat(fixture, chat);
  const changed = { ...current, messages: [{ role: 'assistant', text: 'Второй Маркер' }] };

  await writeChat(fixture, changed);
  assert.deepEqual((await search('токен')).matches, []);
  assert.equal((await search('маркер')).matches[0].snippetSource, 'Второй Маркер');

  const afterChange = chatReads();

  await search('второй');
  assert.equal(chatReads(), afterChange);
  assert.equal(reads.mock.calls.some((call) =>
    path.basename(String(call.arguments[0])) === 'search-unchanged.json'), false);

  await writeChat(fixture, { ...changed, archived: true });

  /**
   * Событие файловой системы может прийти позже завершения записи.
   * Повторяем поиск до обновления кэша с ограничением общего времени.
   */
  const until = async (fn, what) => {
    const deadline = Date.now() + 5000;

    for (;;) {
      if (await fn()) {
        return;
      }
      if (Date.now() > deadline) {
        throw new Error(`не дождались: ${what}`);
      }

      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };

  await until(async () => (await search('маркер')).matches.length === 0, 'правка архива инвалидировала кэш');
  await until(async () => (await search('маркер', 1)).matches.length > 0,
    'архивный поиск нашёл переехавший чат');
  assert.equal((await search('маркер', 1)).matches[0].id, chat.id);
  await fs.unlink(chatPath(fixture, chat));
  await until(async () => (await search('маркер', 1)).matches.length === 0, 'unlink инвалидировал кэш');
});

test('SEARCH-ALL: совпадения не теряются после обычного лимита страницы', async (t) => {

  const chats = Array.from({ length: 1000 }, (_, index) => sampleChat(`match-${index}`, {
    title: `Общий ключ ${index}`,
  }));

  const fixture = await listFixture(t, chats);

  const query = encodeURIComponent('Общий ключ');

  const data = await jsonRequest(fixture.app, 'GET', `${SEARCH}?q=${query}&archived=0`);

  assert.equal(new Set(data.matches.map((match) => match.id)).size, chats.length);
});

test('HEAD-PATCH: метаданные сохраняют ленту и неизвестные поля', async (t) => {

  const chat = sampleChat('patch-one', {
    sessionId: 'session-preserved',
    workdir: { kind: 'grigdesk' },
    customField: { preserved: true },
    inTurnReceipt: { runId: 'old-run' },
  });

  const fixture = await listFixture(t, [chat]);

  const patches = [
    {
      title: 'Новое имя',
      unread: true,
    },
    {
      archived: true,
      closedAt: 444,
    },
    {
      archived: false,
      closedAt: null,
    },
  ];

  for (const patch of patches) {

    const data = await jsonRequest(fixture.app, 'PATCH', `/api/chat/store/chat/${chat.id}`, {
      patch,
      origin: 'tests-window',
    });

    const saved = await readChat(fixture, chat);

    assertLight(data);
    assert.equal(data.head.id, chat.id);

    for (const key of ['messages', 'sessionId', 'workdir', 'customField', 'inTurnReceipt']) {
      assert.deepEqual(saved[key], chat[key]);
    }

    assert.ok(saved.updatedAt >= chat.updatedAt, 'PATCH двигает отметку времени');
    assert.equal(saved.archived, patch.archived ?? false);

    if (patch.closedAt === null) {
      assert.equal('closedAt' in saved, false);
    }
  }

  const before = await readChat(fixture, chat);

  const events = fixture.events.length;

  await jsonRequest(fixture.app, 'PATCH', `/api/chat/store/chat/${chat.id}`, {
    patch: { title: 'Новое имя' },
  });
  assert.equal((await readChat(fixture, chat)).revision, before.revision);
  assert.equal(fixture.events.length, events, 'no-op не будит SSE');
});

test('HEAD-PATCH-REJECT: запрещённые поля и типы не записываются', async (t) => {

  const chat = sampleChat('patch-invalid');

  const fixture = await listFixture(t, [chat]);

  await jsonRequest(fixture.app, 'GET', '/api/chat/store/list');

  const original = await fs.readFile(chatPath(fixture, chat), 'utf8');

  // model — разрешённое view-поле (контракт §7); запрещённые — лента, папка и мусор.
  for (const patch of [{ messages: [] }, { workdir: {} }, { unknown: 1 },
    { title: 5 }, { unread: 'yes' }, { archived: 1 }, { closedAt: 'now' }]) {

    const response = await fixture.app.inject({
      method: 'PATCH',
      url: `/api/chat/store/chat/${chat.id}`,
      payload: { patch },
    });

    assert.equal(response.statusCode, 400, JSON.stringify(patch));
    assert.equal(await fs.readFile(chatPath(fixture, chat), 'utf8'), original);
  }

  const missing = await fixture.app.inject({
    method: 'PATCH',
    url: '/api/chat/store/chat/unknown-id',
    payload: { patch: { title: 'Нет' } },
  });

  assert.equal(missing.statusCode, 404);
});

test('HEAD-PATCH-REJECT: удаляемый чат отвечает 409', async (t) => {

  const gate = Promise.withResolvers();

  const entered = Promise.withResolvers();

  t.after(() => gate.resolve());

  const chat = sampleChat('patch-deleting');

  const fixture = await listFixture(t, [chat]);

  const remove = ChatHistoryStore.prototype.remove;

  t.mock.method(ChatHistoryStore.prototype, 'remove', async function (id) {
    if (id === chat.id) {
      entered.resolve();
      await gate.promise;
    }

    return remove.call(this, id);
  });

  const deleting = fixture.app.inject({
    method: 'DELETE',
    url: `/api/chat/store/chat/${chat.id}`,
  });

  deleting.then(() => {});
  await entered.promise;

  const response = await fixture.app.inject({
    method: 'PATCH',
    url: `/api/chat/store/chat/${chat.id}`,
    payload: { patch: { title: 'Поздняя правка' } },
  });

  gate.resolve();
  await deleting;
  assert.equal(response.statusCode, 409, response.body);
});
