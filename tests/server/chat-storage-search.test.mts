import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import type { CatalogSelection } from '../../server/src/lib/chat/storage/catalog.ts';
import type { StoredChat } from '../../server/src/lib/chat/historyStore.ts';
import type { SQLInputValue } from 'node:sqlite';

import { ChatCatalogPaging } from '../../server/src/lib/chat/catalogPaging.ts';
import { ChatHistoryStore } from '../../server/src/lib/chat/historyStore.ts';
import { openDatabase } from '../../server/src/lib/chat/storage/bootstrap.ts';
import { catalog } from '../../server/src/lib/chat/storage/catalog.ts';
import { EMPTY_CHAT_FILTERS } from '../../shared/chat/chatPaging.ts';
import { findScope } from '../../server/src/lib/chat/storage/heads.ts';
import { page } from '../../server/src/lib/chat/storage/reading.ts';
import { removeChat } from '../../server/src/lib/chat/storage/repository.ts';
import { search } from '../../server/src/lib/chat/storage/search.ts';

interface SearchChat {
  id: string;
  purpose?: string;
  archived?: boolean;
  title: string;
  messages: Array<{ text: string }>;
}

/**
 * Массив ограничен синтетической фикстурой. Независимый эталон повторяет
 * правила окна без FTS5, нормализации Unicode и переписывания спецсимволов.
 */
function reference(chats: SearchChat[], query: string, archived: boolean) {
  const lower = query.trim().toLowerCase();
  const result = [];

  for (const chat of chats) {
    if (!lower || chat.purpose === 'route-editor' || Boolean(chat.archived) !== archived) {
      continue;
    }

    const match = chat.messages.find((message) => message.text.toLowerCase().includes(lower));
    const id = chat.id;

    if (match) {
      const index = match.text.toLowerCase().indexOf(lower);
      const slice = match.text.slice(Math.max(0, index - 24), index + 72);

      result.push({ id, snippetSource: (index > 24 ? '…' : '') + slice });
    } else if (chat.title.toLowerCase().includes(lower)) {
      result.push({ id, snippetSource: '' });
    }
  }

  return result.sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * Подбираем конец первой длинной части по байтам входного JSON.
 * В одном случае сигма перед границей, в другом — сразу после неё.
 */
function sample(id: string, before: string, after: string, extra = {}) {
  const chat = {
    id,
    title: 'Тест поиска',
    messages: [{ role: 'user', text: '' }],
    ...extra,
  };
  const prefix = JSON.stringify(chat).split('"text":"')[0] + '"text":"';
  const padding = 3 * 128 * 1024 - Buffer.byteLength(prefix + before);

  chat.messages[0]!.text = 'a'.repeat(padding) + before + after + 'b'.repeat(100000);
  chat.messages.push({ role: 'assistant', text: 'Позднее совпадение архив, άλφα, abc и 🪵.конец' });

  return chat;
}

/**
 * Загружаем одинаковый набор через настоящий путь переноса.
 * Так поиск сверяется с тем же представлением, которое получит сервер.
 */
async function database(t: TestContext, chats: StoredChat[]) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'db-search-'));
  const dir = path.join(root, '2026-03');

  await fs.mkdir(dir);

  for (const chat of chats) {
    await fs.writeFile(path.join(dir, chat.id + '.json'), JSON.stringify(chat));
  }

  const db = await openDatabase(root, true);

  t.after(async () => {
    db.close();
    await fs.rm(root, { force: true, recursive: true });
  });

  return db;
}

test('точная подстрока совпадает с прежним поиском при FTS5 и без индекса', async (t) => {
  const chats = [
    sample('a', 'архИВ ΣΕΣ', 'Ι ΑΒ', { archived: true }),
    sample('b', 'İİİİİİİİİİİİ   ΓΡΑΜΜΑ', 'Σ! АБВГΔ'),
    sample('c', 'ΕΛΛΗΝΑΣ', '\u0301Σ. Άλφα'),
    sample('d', '🪵.', 'конец'),
    {
      id: 'e',
      title: 'Только название',
      messages: [
        { role: 'user', text: 'Йо"|"~_% 日Жabc\u0000дальше 👋🇺🇳. ΣΓΣ! K. İ A\ud800ефг' },
        {
          role: 'assistant',
          text: ' Второе совпадение abc и _% и "мир" ',
          steps: [{ k: 'text', text: 'Только инструменты' }],
          attachments: [{ name: 'Файл', data: 'Содержимое' }],
        },
      ],
    },
    {
      id: 'f',
      purpose: 'route-editor',
      title: 'Тест поиска',
      messages: [{ text: 'abc' }],
    },
  ];
  const db = await database(t, chats);
  const queries = [
    'abc', 'A', 'аБ', 'АРХИВ', 'ς!', 'ελΛηνασ', 'γρΑμμας', 'σισ', 'σεσι', 'άλφα',
    '🪵.КОНЕЦ', 'Только инструменты', 'Содержимое', 'ЙО"', 'о"|"', '_%', '~_%',
    'Только НАзВаНиЕ', 'дальше', '👋🇺🇳', 'bc\u0000д', 'abc\u0000д', 'ef', '日ЖA', 'K.',
    'i\u0307 a', '\ud800ефг', ' тест ПОИСКА ', '', '   ', 'АБВГΔ', '"мир"', '.конец',
  ];

  assert.equal(db.searchable, true);

  for (const enabled of [true, false]) {
    db.searchable = enabled;

    for (const query of queries) {
      for (const archived of [false, true]) {
        assert.deepEqual(search(db, query, archived), reference(chats, query, archived), query);
      }
    }
  }
});

test('планы окна, логической области и поиска используют фактические индексы', async (t) => {
  const db = await database(t, [{ id: 'item', messages: [{ role: 'user', text: 'abc' }] }]);

  page(db, { id: 'item', limit: 3 });
  findScope(db, {
    purpose: 'companion',
    key: 'companion:global',
    task: null,
  });
  search(db, 'abc', false);

  const explain = (pattern: RegExp, ...args: SQLInputValue[]) => {
    const sql = [...db.statements.keys()].find((key) => pattern.test(key));

    assert.ok(sql, pattern.toString());

    return db.raw.prepare('EXPLAIN QUERY PLAN ' + sql).all(...args).map((row) => row.detail).join('\n');
  };

  const window = explain(/SELECT \* FROM messages\s+WHERE tape=\? AND pos>=\? AND pos<\? ORDER BY pos/,
    1, 0, 40);
  const scope = explain(/WHERE id IN \(\s+SELECT id FROM chats/, 'companion', '', 'companion', '', '');
  const index = explain(/CROSS JOIN messages m ON m.id=f.rowid/, '"abc"', 0);

  assert.match(window, /SEARCH messages .*tape=\? AND pos/);
  assert.doesNotMatch(window, /SCAN messages/);
  assert.match(scope, /by_scope/);
  assert.match(scope, /by_identity/);
  assert.match(index, /VIRTUAL TABLE INDEX/);
  assert.match(index, /SEARCH m USING INTEGER PRIMARY KEY/);
});

test('проект перепроверяется, если во время сверки принадлежности сменился chat.taskId', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'db-scope-'));
  const calls: string[] = [];
  const history = new ChatHistoryStore({
    chatsDir: root,
    catalogTaskProject: async (id) => {
      calls.push(id);

      if (id === '1') {
        await history.patchExecution('item', () => ({ taskId: '2' }));
      }

      return id === '1' ? 'first' : 'second';
    },
  });

  t.after(async () => {
    await history.closeCatalog();
    await fs.rm(root, { force: true, recursive: true });
  });

  await history.commit('item', { type: 'create', seed: { id: 'item', taskId: '1' } });

  const paging = new ChatCatalogPaging(history, () => new Set());
  const former = await paging.page({ project: 'first' });

  assert.deepEqual(former.sessions, []);
  assert.deepEqual(calls, ['1', '2']);

  const current = await paging.page({ project: 'second' });

  assert.equal(current.sessions.length, 1);
  assert.equal(current.sessions[0]?.catalogProjectId, 'second');
});

test('порядок одним запросом, повтор и top читают только видимую часть', async (t) => {
  const chats = Array.from({ length: 250 }, (_, index) => ({
    id: 'plain-' + index,
    title: index === 20 ? 'А\0🪵' : 'Заголовок',
    updatedAt: 9000 - index,
    messages: [],
  }));
  const db = await database(t, chats);
  const added = [];
  const original = db.run.bind(db);

  t.mock.method(db, 'run', (sql: string, ...args: SQLInputValue[]) => {
    if (/INSERT INTO (selected|slots)/.test(sql)) {
      added.push(sql);
    }

    return original(sql, ...args);
  });

  const first = {
    scope: 'all',
    working: [],
    registry: {},
    filters: EMPTY_CHAT_FILTERS,
    archived: false,
    freshBefore: 0,
    search: '',
    top: false,
    cursor: '',
    limit: 40,
  };
  const page = (options: Partial<CatalogSelection> = {}) => {
    const response = catalog(db, {
      token: 'request',
      waiting: [],
      now: 100,
      selection: { ...first, ...options },
    });

    assert.ok('items' in response);

    return response;
  };
  const result = page();

  assert.deepEqual(result.items.map((row) => row.id), chats.slice(0, 40).map((row) => row.id));
  assert.deepEqual(page().page, result.page);
  assert.deepEqual(page({ top: true }).items, result.items);
  assert.ok(result.page?.nextCursor);
  assert.equal(page({ cursor: result.page.nextCursor }).items[0]?.id, 'plain-40');
  assert.equal(added.length, 1);

  for (const q of ['\0', '🪵', '\uD83E', 'а\0', 'А\0🪵']) {
    assert.deepEqual(search(db, q, false), [{ id: 'plain-20', snippetSource: '' }]);
  }
});

test('получатели вкладки и допуска БД обходятся без всех шапок, черновиков и сообщений', async (t) => {
  const { createChatBrowserOwnerSource } = await import('../../server/src/lib/chat/browserOwners.ts');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'history-targets-'));
  const calls: string[] = [];
  const history = new ChatHistoryStore({
    chatsDir: root,
    catalogTaskProject: async (id) => {
      calls.push(id);

      return id === '12' ? 'sample' : 'other';
    },
  });

  t.after(async () => {
    await history.closeCatalog();
    await fs.rm(root, { force: true, recursive: true });
  });

  const folder = {
    kind: 'project',
    projectId: 'sample',
    repoKey: null,
  };
  const chats = Array.from({ length: 270 }, (_, i) => ({
    id: 'key' + String(i).padStart(3, '0'),
    title: 'Получатель ' + i,
    taskId: i >= 140 && i !== 268 ? '11' : i === 139 ? '12' : null,
    ...(i === 141 || i === 138 ? { workdir: folder } : {}),
    archived: i === 269,
    draft: 'Не передавать',
    createdAt: 123,
  }));

  for (const chat of chats) {
    await history.commit(chat.id, { type: 'create', seed: chat });
  }

  const original = history.request.bind(history);
  const transfers: Array<{ name: string; size: number }> = [];

  t.mock.method(history, 'request', async (...[name, input]: Parameters<typeof original>) => {
    assert.ok(!['webHeads', 'heads', 'ids'].includes(name), name);

    const data = await original(name, input);

    if (name !== 'normalize') {
      assert.doesNotMatch(JSON.stringify(data), /Не передавать|previewSource|lastReply/);
    }

    transfers.push({ name, size: Array.isArray(data) ? data.length : 0 });

    return data;
  });

  const browser = createChatBrowserOwnerSource({
    history,
    trustedProject: async (id) => {
      if (id === '11') {
        throw new Error('Нет проекта');
      }

      return 'sample';
    },
  });
  const result = await browser.list(3);

  assert.deepEqual(result.map((row) => row.label), ['Чат key268', 'Чат key139', 'Чат key138']);
  assert.ok(transfers.every((item) => item.size <= 128));
  assert.ok(transfers.length < 10);

  const pages = new ChatCatalogPaging(history, () => new Set());
  const targets = await pages.projectTargets('sample');

  assert.deepEqual(targets.map((target) => target.id), ['key138', 'key139']);
  assert.deepEqual(calls, ['11', '12']);
  assert.deepEqual(await pages.projectTargets('@none'), []);
  assert.equal((await history.request('stats', undefined)).reads.messages, 0);
});

test('поиск по номеру терпит пробелы, доверенный проект требует точный номер', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'history-task-scope-'));
  const calls: string[] = [];
  const history = new ChatHistoryStore({
    chatsDir: root,
    catalogTaskProject: async (id) => {
      calls.push(id);

      return 'verified';
    },
  });

  t.after(async () => {
    await history.closeCatalog();
    await fs.rm(root, { force: true, recursive: true });
  });

  for (const [id, taskId] of Object.entries({
    clean: '71',
    padded: ' 71 ',
    pseudo: 'none',
    empty: '',
  })) {
    const workdir = {
      kind: 'project',
      projectId: 'original',
      repoKey: null,
    };
    const seed = {
      id,
      taskId,
      workdir,
    };

    await history.commit(id, { type: 'create', seed });
  }

  const paging = new ChatCatalogPaging(history, () => new Set());
  const byId = async (filters: Record<string, string>) => (
    (await paging.page(filters)).sessions.map((row) => row.id).sort()
  );

  assert.deepEqual(await byId({ task: '71', project: 'verified' }), ['clean']);
  assert.deepEqual(await byId({ task: '71', project: 'original' }), ['padded']);
  assert.deepEqual(await byId({ task: '71' }), ['clean', 'padded']);
  assert.deepEqual(await byId({ task: 'none' }), ['empty']);
  assert.deepEqual((await paging.projectTargets('verified')).map((row) => row.id), ['clean']);
  assert.equal((await history.webHead('padded'))?.catalogProjectId, 'original');
  // Две страницы с проектом, одна без него и выбор получателя БД.
  assert.deepEqual(calls, ['71', '71', '71', '71']);
});

test('уникальное совпадение в конце длинного текста не читает весь префикс', async (t) => {
  const count = 8 * 1024 * 1024;
  const text = 'İ'.repeat(48) + 'b'.repeat(count) + 'Проверка';
  const chat = {
    id: 'item',
    title: 'Сверка',
    messages: [{ text }],
  };
  const db = await database(t, [chat]);

  for (const q of ['проверка', 'РК', 'п', 'нет такого', 'İ', 'b'.repeat(512) + 'пр']) {
    const initial = db.reads.bytes;
    const matches = search(db, q, false);

    assert.deepEqual(matches, reference([chat], q, false));

    if (q.length <= 256) {
      assert.ok(db.reads.bytes - initial < count / 4, 'объём чтения для ' + q);
    }
  }
});

test('частый префикс не заставляет читать все длинные сообщения', async (t) => {
  const chats = Array.from({ length: 64 }, (_, i) => ({
    id: 'plain-' + i.toString().padStart(3, '0'),
    title: 'Проверка',
    messages: [{ text: 'Показать историю ' + i + ' 🗃 ' + 'ы'.repeat(32 * 1024) }],
  }));
  const db = await database(t, chats);
  const initial = db.reads.bytes;
  const query = 'Показать историю 27 🗃';

  assert.deepEqual(search(db, query, false), reference(chats, query, false));

  const bytes = db.reads.bytes - initial;

  assert.ok(bytes > 0 && bytes < 256 * 1024, `прочитано ${bytes} байт`);
});

test('продолжение одного поиска переиспользует попадания до смены поколения', async (t) => {
  const chats = [{
    id: 'first',
    title: 'Сверка',
    messages: [{ text: 'Найти запись' }],
  }];
  const db = await database(t, chats);
  const query = 'Найти запись';

  assert.deepEqual(search(db, query, false), reference(chats, query, false));

  const initial = db.reads.bytes;

  assert.deepEqual(search(db, query.toLowerCase(), false), reference(chats, query, false));
  assert.equal(db.reads.bytes, initial);
  assert.deepEqual(search(db, query, true), []);
  assert.deepEqual(search(db, query, false), reference(chats, query, false));
  assert.ok(db.reads.bytes > initial);
  removeChat(db, 'first', Date.now());
  assert.deepEqual(search(db, query, false), []);
});

test('для букв и пар FTS5 исключает посторонние тексты и пропускает поздние совпадения', async (t) => {
  const chats = [
    {
      id: 'notes',
      title: 'Реплики',
      messages: Array.from({ length: 32 }, () => ({ text: 'без данных ' + 'ы'.repeat(8192) })),
    },
    {
      id: 'one',
      title: 'Строки',
      messages: [{ text: 'БД 🧭' }, { text: 'бД 🧭' + 'э'.repeat(8192) }],
    },
  ];
  const db = await database(t, chats);

  for (const q of ['БД', '🧭', 'в', 'Д 🧭']) {
    const initial = db.reads.bytes;

    assert.deepEqual(search(db, q, false), reference(chats, q, false));
    assert.ok(db.reads.bytes - initial < 128, 'короткий запрос ' + q);
  }
});

test('пары учитывают разделитель, суррогаты, расширение регистра и границы кодовых точек', async (t) => {
  const edge = 'A'.repeat(16383) + '🪵o🪴' + 'z'.repeat(18000);
  const fragments = ['Я\x01м"\0🌿ᎪΣΩ\x01\x01', '💡a\ud800b\udf00t.İΔ\'', '「👁」Ж"AND\\"', '🌱', 'Ф'];
  const chats = [...fragments, edge].map((text, i) => ({
    id: 'key-' + i,
    title: 'Проверка',
    messages: [{ text }],
  }));
  const db = await database(t, chats);
  const queries = new Set(['🪵o', 'a🪵', 'o🪴z', '🪴', 'aa', 'а', 'бд']);

  for (const fragment of fragments) {
    for (let i = 0; i < fragment.length; i++) {
      for (let size = 1; size <= 9; size++) {
        queries.add(fragment.slice(i, i + size));
      }
    }
  }

  for (const query of queries) {
    assert.deepEqual(search(db, query, false), reference(chats, query, false), JSON.stringify(query));
  }
});
