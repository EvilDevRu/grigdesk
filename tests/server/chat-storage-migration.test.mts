import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import type { MigrationReport } from '../../server/src/lib/chat/storage/contract.ts';
import type { ChatMessage } from '../../server/src/lib/chat/historyStore.ts';
import { fileURLToPath } from 'node:url';

import { ChatHistoryError } from '../../server/src/lib/chat/historyError.ts';
import { HistoryClient } from '../../server/src/lib/chat/storage/client.ts';
import { maintain } from '../../server/src/lib/chat/storage/maintenance.ts';
import { dryRun } from '../../server/src/lib/chat/storage/migration.ts';
import { readLegacy } from '../../server/src/lib/chat/storage/legacyReader.ts';

/**
 * Вся проверка работает с одной новой папкой. Исходники и мигрированные
 * копии удаляются только в конце вместе с синтетическим корнем.
 */
async function scratch(t: TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'history-migration-'));

  t.after(() => fs.rm(root, {
    recursive: true,
    force: true,
    maxRetries: 5,
  }));

  return root;
}

test('сканер читает UTF-8 и escape на любом разрезе, оставляет поля за messages', async (t) => {
  const file = path.join(await scratch(t), 'sample.json');
  const source = String.raw`{"id":"abc","extra":{"messages":[1,2]},
    "mess\u0061ges":[{"role":"user","text":"Абв🙂\uD83C\uDF3F\uD800\n\"\t]","a":true},
    {"role":"assistant","steps":[{"text":"\\\"{},"},null],"text":"\u0000"}],
    "post":["ю",null,false],"number":1.2e-7,"__proto__":123}`;
  const { messages, ...meta } = JSON.parse(source);

  await fs.writeFile(file, source);

  for (let size = 1; size < 105; size++) {
    const rows: ChatMessage[] = [];
    const result = readLegacy(file, {
      onMessage: (row) => rows.push({ ...row }),
    }, size);

    assert.deepEqual(rows, messages);
    assert.deepEqual({ ...result.metadata }, meta);
    assert.equal(result.hash, createHash('sha256').update(source).digest('hex'));
    assert.equal(result.messages, 2);
    assert.equal(result.bytes, Buffer.byteLength(source));
  }
});

test('незакрытые, повреждённые или двусмысленные записи не считаются прочитанными', async (t) => {
  const file = path.join(await scratch(t), 'invalid.json');

  for (const bad of [
    '', 'null', '{}{}', '{"a":1,}', '{"messages":[], "messages":[]}', '{"messages":false}',
    '{"messages":[{},]}', '{"messages":[null]}', '{"messages":[{"text":"a\\q"}]}',
    '{"messages":[{"text":"a\\u01"}]}', '{"messages":[{"text":"hi"}', '{"a":2 "b":1}',
    Buffer.from([123, 34, 120, 34, 58, 34, 255, 34, 125]),
  ]) {
    await fs.writeFile(file, bad);
    assert.throws(() => readLegacy(file, {}, 3), { name: 'InvalidHistory' });
  }
});

test('длинный скаляр читается частями с сохранением экранирования и пустых полей', async (t) => {
  const file = path.join(await scratch(t), 'single.json');
  const text = 'аб"🌦\t\n\\\u0000'.repeat(90000) + '\ud880';
  const original = JSON.stringify({ messages: [{ text, steps: [] }] });
  const chunks: string[] = [];

  await fs.writeFile(file, original);
  readLegacy(file, {
    onText: (part) => chunks.push(part),
    onMessage(message, info) {
      assert.equal(message.text, text.slice(0, 2048));
      assert.equal(info?.bytes, Buffer.byteLength(JSON.stringify(text)));
      assert.deepEqual(message.steps, []);
    },
  }, 65537);

  assert.ok(chunks.length > 3);
  assert.equal('"' + chunks.join('') + '"', JSON.stringify(text));
});

test('прерванная миграция проверяет все файлы, повтор сохраняет оригиналы и не плодит чаты',
  async (t) => {
    const root = await scratch(t);
    const dir = path.join(root, '2026-01');
    const before = {
      id: 'one',
      title: 'Один',
      revision: 15,
      draft: 'Вопрос',
      draftAttachments: [{ name: 'Черновик' }],
      messages: [
        {
          role: 'user',
          text: 'Текст\u0000строки',
          attachments: [{ name: 'Файл', id: 5 }],
        },
        {
          role: 'assistant',
          text: 'Ответ',
          steps: [{ k: 'text', text: 'Я'.repeat(4096) }],
        },
      ],
      extra: { messages: ['внутреннее'] },
    };
    const source = JSON.stringify(before, null, 2);

    await fs.mkdir(dir);
    await fs.writeFile(path.join(dir, 'one.json'), source);
    await fs.writeFile(path.join(dir, 'two.json'), '{"id":"two"');
    await fs.writeFile(path.join(dir, 'zzz.json'), '{"messages":[],"id":"zzz"}');
    await fs.writeFile(path.join(root, 'deleted.json'), '{"deleted":[{"id":"gone","at":55}]}');

    assert.deepEqual(dryRun(root).errors, [{ file: '2026-01/two.json', code: 'invalid_json' }]);
    assert.deepEqual((await fs.readdir(root)).sort(), ['2026-01', 'deleted.json']);
    await assert.rejects(HistoryClient.open(root), { code: 'history_migration_required' });
    await assert.rejects(HistoryClient.open(root, true), (error) => {
      assert.ok(error instanceof ChatHistoryError);
      assert.equal(error.code, 'history_invalid');
      assert.equal((error.conflicts[0] as MigrationReport).imported, 2);

      return true;
    });

    assert.equal(await fs.readFile(path.join(dir, 'one.json'), 'utf8'), source);

    await fs.writeFile(path.join(dir, 'two.json'), '{"id":"two"}');

    const client = await HistoryClient.open(root, true);

    try {
      const report = await client.call('report', undefined);

      assert.ok(report);
      assert.equal(report.reused, 2);
      assert.equal(report.imported, 1);
      assert.equal(report.state, 'active');
      assert.deepEqual(await client.call('verify', undefined), { chats: 3, messages: 2 });
    } finally {
      await client.close();
    }

    assert.equal(await fs.readFile(path.join(root, '.history-v2/legacy/2026-01/one.json'), 'utf8'), source);

    const reopened = await HistoryClient.open(root, true);

    assert.deepEqual(await reopened.call('verify', undefined), { chats: 3, messages: 2 });
    await reopened.close();

    await fs.mkdir(dir);
    await fs.writeFile(path.join(dir, 'one.json'), source);
    await assert.rejects(HistoryClient.open(root, true), { code: 'history_inconsistent' });
  });

test('без оригиналов сервер работает, а verify, backup и export называют причину отказа', async (t) => {
  const root = await scratch(t);
  const dir = path.join(root, '2026-01');

  await fs.mkdir(dir);
  await fs.writeFile(path.join(dir, 'one.json'), '{"id":"one","messages":[{"role":"user","text":"Вопрос"}]}');

  const client = await HistoryClient.open(root, true);

  try {
    assert.deepEqual(await client.call('verify', undefined), { chats: 1, messages: 1 });
  } finally {
    await client.close();
  }

  await fs.rm(path.join(root, '.history-v2/legacy'), { recursive: true });

  // Лента читается и без архива: потеря оригиналов — не сбой диска,
  // поэтому сервер открывается, а отказ даёт только сверка с исходниками.
  const reopened = await HistoryClient.open(root);

  try {
    assert.deepEqual(await reopened.call('verify', undefined), { chats: 1, messages: 1 });

    const page = await reopened.call('page', {
      id: 'one',
      before: '',
      limit: 40,
    });

    assert.equal(page?.chat.messages?.length, 1);
  } finally {
    await reopened.close();
  }

  for (const op of ['verify', 'backup', 'export'] as const) {
    await assert.rejects(maintain({
      op,
      root,
      out: `${root}-${op}`,
    }), { code: 'history_originals' });
  }
});

test('чат в месяце и в deleted.json блокирует активацию до ручного решения, но переносится', async (t) => {
  const root = await scratch(t);
  const dir = path.join(root, '2026-01');

  await fs.mkdir(dir);
  await fs.writeFile(
    path.join(dir, 'gone.json'),
    '{"id":"gone","messages":[{"role":"user","text":"Вопрос"}]}',
  );
  await fs.writeFile(path.join(root, 'deleted.json'), '{"deleted":[{"id":"gone","at":55}]}');

  // Старый сервер показывал такой чат: удаление не успело снять файл. Новый
  // не решает за оператора — ни воскресить, ни потерять — и ждёт разбора.
  assert.deepEqual(dryRun(root).errors, [{ file: '2026-01/gone.json', code: 'deleted_conflict' }]);
  await assert.rejects(HistoryClient.open(root, true), (error) => {
    assert.ok(error instanceof ChatHistoryError);
    assert.equal(error.code, 'history_invalid');
    assert.deepEqual((error.conflicts[0] as MigrationReport).errors, [
      { file: '2026-01/gone.json', code: 'deleted_conflict' },
    ]);
    assert.equal((error.conflicts[0] as MigrationReport).imported, 1);

    return true;
  });

  assert.ok(!await fs.stat(path.join(root, '.history-active')).catch(() => null));
});

test('412 МиБ в одном поле text переносятся без строки размера файла в V8', {
  skip: process.env.GRIGDESK_TEST_LARGE_HISTORY !== '1',
  timeout: 300000,
}, async (t) => {
  const root = await scratch(t);
  const dir = path.join(root, '2026-01');
  const file = path.join(dir, 'large.json');
  const chunk = Buffer.alloc(1024 * 1024, 97);

  await fs.mkdir(dir);
  await fs.writeFile(file, '{"id":"large","messages":[{"role":"user","text":"');

  for (let i = 0; i < 412; i++) {
    await fs.appendFile(file, chunk);
  }

  await fs.appendFile(file, 'проверка"}],"draft":"хвост"}');

  const start = performance.now();
  const client = await HistoryClient.open(root, true);

  try {
    assert.equal((await client.call('report', undefined))?.messages, 1);
    assert.deepEqual(await client.call('verify', undefined), { chats: 1, messages: 1 });

    const afterImport = performance.now();

    const matches = await client.call('search', { query: 'проверка', archived: false });

    assert.ok(matches[0]);
    assert.equal(matches[0].id, 'large');
    assert.match(matches[0].snippetSource, /проверка/);

    const heap = (await client.call('stats', undefined)).workerHeap;

    t.diagnostic(JSON.stringify({
      heap,
      searchMs: Math.round(performance.now() - afterImport),
      peakRSS: process.resourceUsage().maxRSS,
      milliseconds: Math.round(performance.now() - start),
    }));
  } finally {
    await client.close();
  }

  const out = root + '-out';

  t.after(() => fs.rm(out, { recursive: true, force: true }));

  const cli = fileURLToPath(new URL('../../server/scripts/chatStorage.mts', import.meta.url));
  const result = spawnSync(process.execPath, [cli, 'export', '--chats-dir', root, '--out', out], {
    timeout: 180000,
    encoding: 'utf8',
  });

  assert.equal(result.status, 0, result.stdout + result.stderr);

  const copy = readLegacy(path.join(out, '2026-01/large.json'));
  const original = readLegacy(path.join(root, '.history-v2/legacy/2026-01/large.json'));

  assert.equal(copy.digest, original.digest);
  assert.deepEqual(copy.metadata, original.metadata);
});

test('повреждённые поля отклоняются пофайлово до активации и не мешают следующему чату', async (t) => {
  const root = await scratch(t);
  const dir = path.join(root, '2026-10');
  const records = {
    a: '{"id":"a","messages":[{"role":"assistant","usage":{"cost":1e450}}]}',
    b: '{"id":"b","messages":[{"text":{"toString":"повреждено"}}]}',
    c: '{"id":"c","title":{"toString":42},"messages":[]}',
    d: '{"id":"d","messages":[{"role":"user\\u0000","text":"Текст"}]}',
    e: '{"id":"e","messages":[{"text":"строка 1e450\\u0000"}]}',
  };

  await fs.mkdir(dir);

  for (const [id, source] of Object.entries(records)) {
    await fs.writeFile(path.join(dir, id + '.json'), source);
  }

  const report = dryRun(root);

  assert.deepEqual(report.errors.map(({ file }) => file), [
    '2026-10/a.json', '2026-10/b.json', '2026-10/c.json',
    '2026-10/d.json',
  ]);
  assert.equal(report.messages, 1);
  await assert.rejects(HistoryClient.open(root, true), (error) => {
    assert.ok(error instanceof ChatHistoryError);
    assert.equal(error.code, 'history_invalid');

    const actual = error.conflicts[0] as MigrationReport;

    assert.deepEqual(actual.errors, report.errors);
    assert.equal(actual.imported, 1);

    return true;
  });

  for (const [id, source] of Object.entries(records)) {
    assert.equal(await fs.readFile(path.join(dir, id + '.json'), 'utf8'), source);
  }

  await assert.rejects(fs.stat(path.join(root, '.history-active')), { code: 'ENOENT' });
});

test('выбор родительской папки или монолитного файла не создаёт пустой архив', async (t) => {

  for (const name of ['chats', 'chats.json']) {
    const root = await scratch(t);

    if (name === 'chats') {
      await fs.mkdir(path.join(root, name, '2026-01'), { recursive: true });
    } else {
      await fs.writeFile(path.join(root, name), '{"sessions":[]}');
    }

    assert.deepEqual(dryRun(root).errors, [{ file: name, code: 'unknown_layout' }]);
    await assert.rejects(HistoryClient.open(root, true), { code: 'history_layout' });
    await assert.rejects(fs.stat(path.join(root, '.history-active')), { code: 'ENOENT' });
    await assert.rejects(fs.stat(path.join(root, '.history-v2')), { code: 'ENOENT' });
  }
});

test('повтор ключа в памятках, метаданных или шаге не может молча заменить исходные данные', async (t) => {
  const root = await scratch(t);
  const month = path.join(root, '2026-03');
  const files = {
    'meta.json': '{"nested":{"activeId":"a","activeId":"b"}}',
    'deleted.json': '{"deleted":[{"id":"gone","at":1}],"deleted":[]}',
    '2026-03/a.json': String.raw`{"id":"a","messages":[{"steps":[{"k":"res","t\u0065xt":"a","text":"b"}]}]}`,
    '2026-03/b.json': '{"id":"b","workdir":{"kind":"path","kind":"grigdesk"},"messages":[]}',
    '2026-03/c.json': '{"id":"c","messages":[{"sequence":9007199254740992}]}',
    '2026-03/d.json': '{"id":"d","historyClearId":"a\\u0000b","messages":[]}',
  };

  await fs.mkdir(month);
  await fs.writeFile(path.join(month, 'x.json'), JSON.stringify({
    id: 'x',
    messages: [{ steps: [{ k: 'res', text: 'a:"b:c"\\:d' }, { k: 'res', text: ':' }] }],
  }));

  for (const [file, text] of Object.entries(files)) {
    await fs.writeFile(path.join(root, file), text);
  }

  const errors = dryRun(root).errors;

  assert.deepEqual(errors.map((item) => item.file).sort(), Object.keys(files).sort());
  await assert.rejects(HistoryClient.open(root, true), (error) => {
    assert.ok(error instanceof ChatHistoryError);
    assert.equal(error.code, 'history_invalid');

    const actual = error.conflicts[0] as MigrationReport;

    assert.deepEqual(actual.errors, errors);
    assert.equal(actual.imported, 1);

    return true;
  });
  await assert.rejects(fs.stat(path.join(root, '.history-active')), { code: 'ENOENT' });

  for (const [file, text] of Object.entries(files)) {
    assert.equal(await fs.readFile(path.join(root, file), 'utf8'), text);
  }
});

test('новая база исключает частную историю из Git и оставляет правила владельца неизменными', async (t) => {
  const root = await scratch(t);
  const ignored = path.join(root, '.gitignore');
  const custom = '*\n!.gitignore\n!README.md\n';

  await (await HistoryClient.open(root)).close();
  assert.equal(await fs.readFile(ignored, 'utf8'), '*\n!.gitignore\n');
  await fs.writeFile(ignored, custom);
  await (await HistoryClient.open(root)).close();
  assert.equal(await fs.readFile(ignored, 'utf8'), custom);

  const other = await scratch(t);

  await fs.symlink(ignored, path.join(other, '.gitignore'));
  await assert.rejects(HistoryClient.open(other), { code: 'history_path' });
  assert.equal(await fs.readFile(ignored, 'utf8'), custom);
  await assert.rejects(fs.stat(path.join(other, '.history-active')), { code: 'ENOENT' });
});

test('невосстановимое округление числа или даты блокирует только повреждённый файл', async (t) => {
  const root = await scratch(t);
  const dir = path.join(root, '2026-10');
  const fields = {
    a: '"usage":{"external":9007199254740993}',
    b: '"steps":[{"k":"res","cost":1e-500}]',
    c: '"attachments":[{"size":99999999999999999999}]',
    d: '"usage":{"approx":0.10000000000000000001}',
    e: '"at":{"toString":"повреждено"}',
    f: '"at":999999999999999999999999',
    g: '"text":"1e-500","nested":["1234567890123456789",1.00000000000000000,1.0e-200,1.5e+020,5e-324]',
  };

  await fs.mkdir(dir);

  for (const [id, field] of Object.entries(fields)) {
    await fs.writeFile(path.join(dir, id + '.json'), `{"id":"${id}","messages":[{${field}}]}`);
  }

  const report = dryRun(root);

  assert.deepEqual(report.errors.map(({ file }) => file), [
    '2026-10/a.json', '2026-10/b.json', '2026-10/c.json',
    '2026-10/d.json', '2026-10/e.json', '2026-10/f.json',
  ]);
  assert.equal(report.messages, 1);
  await assert.rejects(HistoryClient.open(root, true), (error) => {
    assert.ok(error instanceof ChatHistoryError);
    assert.equal(error.code, 'history_invalid');

    const actual = error.conflicts[0] as MigrationReport;

    assert.deepEqual(actual.errors, report.errors);
    assert.equal(actual.imported, 1);

    return true;
  });
  await assert.rejects(fs.stat(path.join(root, '.history-active')), { code: 'ENOENT' });
});

test('квитанция длинного уточнения сверяется по всему тексту, включая конец', async (t) => {
  const root = await scratch(t);
  const dir = path.join(root, '2026-03');
  const text = 'a'.repeat(310000) + '🙂\nконец';
  const message = {
    kind: 'in-turn',
    role: 'user',
    parentTurnId: 'original',
    messageId: 'msg-1',
    runId: 'run-1',
    text,
  };

  await fs.mkdir(dir);
  await fs.writeFile(path.join(dir, 'long.json'), JSON.stringify({ id: 'long', messages: [message] }));

  const client = await HistoryClient.open(root, true);
  const entry = {
    ...message,
    chatKey: 'long',
    sequence: 1,
    revision: 1,
    acceptedAt: 1,
    updatedAt: 1,
    state: 'consumed' as const,
    fingerprint: 'synthetic',
  };

  try {
    for (const other of [text.slice(0, -1), text + ' ', text.slice(0, -1) + '!']) {
      assert.equal(await client.call('storedReceipt', { ...entry, text: other }), false);
    }

    assert.equal(await client.call('storedReceipt', entry), true);
  } finally {
    await client.close();
  }
});

test('история с нечитаемым курсором или полями доставки не становится активной', async (t) => {
  const root = await scratch(t);
  const month = path.join(root, '2026-03');
  const malformed = { toString: 'невозможное преобразование' };
  const broken = [
    { mobileHistoryEpoch: malformed },
    { mobileHistoryEpoch: 'не число' },
    { revision: 'повреждена' },
    { revision: 1.5 },
    { revision: Number.MAX_SAFE_INTEGER },
    ...['sequence', 'revision', 'startedAt', 'sentAt', 'completedAt'].map((field) => ({
      messages: [{ role: 'assistant', [field]: malformed }],
    })),
  ];

  await fs.mkdir(month);

  for (const [index, fields] of broken.entries()) {
    const id = 'bad' + index;

    await fs.writeFile(path.join(month, id + '.json'), JSON.stringify({
      id,
      messages: [],
      ...fields,
    }));
  }

  const valid = {
    id: 'keep',
    revision: 4,
    mobileHistoryEpoch: 5,
    messages: [{
      role: 'user',
      sentAt: 123,
      extension: malformed,
    }],
  };

  await fs.writeFile(path.join(month, 'keep.json'), JSON.stringify(valid));

  const errors = dryRun(root).errors;

  assert.deepEqual(errors.map(({ file }) => file), broken.map((_, i) => `2026-03/bad${i}.json`).sort());
  await assert.rejects(HistoryClient.open(root, true), (error) => {
    assert.ok(error instanceof ChatHistoryError);
    assert.equal(error.code, 'history_invalid');

    const actual = error.conflicts[0] as MigrationReport;

    assert.deepEqual(actual.errors, errors);
    assert.equal(actual.imported, 1);

    return true;
  });
  await assert.rejects(fs.stat(path.join(root, '.history-active')), { code: 'ENOENT' });
});

test('изменение у границы счётчика не лишает архив возможности возврата', async (t) => {
  const root = await scratch(t);
  const month = path.join(root, '2026-03');
  const chat = {
    id: 'preserve',
    revision: Number.MAX_SAFE_INTEGER - 1,
    messages: [{ role: 'user', text: 'Сохранить без потерь' }],
  };

  await fs.mkdir(month);
  await fs.writeFile(path.join(month, 'preserve.json'), JSON.stringify(chat));

  const client = await HistoryClient.open(root, true);

  try {
    await assert.rejects(client.call('write', {
      id: chat.id,
      surface: 'chats',
      now: 987,
      change: {
        type: 'user',
        message: {
          role: 'user',
          turnId: 'limit',
          text: 'Не подтверждать',
          sentAt: 123,
        },
      },
    }), { code: 'history_counter' });
    assert.deepEqual((await client.call('page', { id: chat.id }))!.chat, chat);
  } finally {
    await client.close();
  }
});
