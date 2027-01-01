import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';

import { readCodexLines } from '../../server/src/lib/executors/_codexLines.ts';
import { createCodexPreview } from '../../server/src/lib/executors/_codexPreview.ts';
import { codexAppServerRequest } from '../../server/src/lib/executors/codex.ts';

const LIMIT = 32 * 1024 * 1024;

test('Codex сохраняет UTF-8 между порциями, соседние строки и хвост до EOF', async () => {
  const stdout = new PassThrough();
  const bytes = Buffer.from('{"name":"ёж"}\n{}\n{"id":2}');
  const messages = [];

  readCodexLines(stdout, (line) => messages.push(JSON.parse(line)), assert.fail);
  stdout.write(bytes.subarray(0, 10));
  stdout.end(bytes.subarray(10));
  await once(stdout, 'end');

  assert.deepEqual(messages, [{ name: 'ёж' }, {}, { id: 2 }]);
});

test('граница Codex считается в байтах каждой строки до перевода строки', () => {
  const stdout = new PassThrough();
  const sizes = [];
  const errors = [];
  const part = Buffer.alloc(LIMIT / 2, 0x61);

  readCodexLines(stdout, (line) => sizes.push(line.length), (error) => errors.push(error));
  stdout.write(part);
  stdout.write(part);
  stdout.write('\nOK\n');
  assert.deepEqual(sizes, [LIMIT, 2]);
  assert.equal(errors.length, 0);

  stdout.write(part);
  stdout.write(part.subarray(1));
  stdout.write('я\nостаток\n');
  stdout.end('ещё\n');

  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /32 МиБ/);
  assert.deepEqual(sizes, [LIMIT, 2]);
});

test('крупная строка не поглощает соседние события и сохраняет код завершения команды', () => {
  const stdout = new PassThrough();
  const messages = [];
  const head = '{"method":"item/completed","params":{"item":{"type":"commandExecution",'
    + '"id":"тест","command":"пример","aggregatedOutput":"';
  const tail = '","exitCode":3},"turnId":"ход","threadId":"чат"}}';

  readCodexLines(stdout, (line) => messages.push(line), assert.fail, (event, bytes) => {
    messages.push({ event, bytes });
  });
  stdout.write('до\n' + head);
  stdout.write(Buffer.alloc(LIMIT, 0x61));
  assert.deepEqual(messages, ['до']);
  stdout.end(tail + '\r\nпосле\n');

  assert.deepEqual(messages, ['до', {
    bytes: LIMIT + Buffer.byteLength(head + tail + '\r'),
    event: {
      method: 'item/completed',
      params: {
        item: {
          type: 'commandExecution',
          id: 'тест',
          command: 'пример',
          aggregatedOutput: null,
          exitCode: 3,
        },
        turnId: 'ход',
        threadId: 'чат',
      },
    },
  }, 'после']);
});

test('превью учитывает экранирование, UTF-8 и вложенные результаты при любом разбиении', () => {
  const text = 'ёж\\",}"\\'.repeat(2200);
  const event = {
    params: {
      threadId: 'поток',
      turn: {
        items: [
          {
            type: 'agentMessage',
            id: 'first',
            text: 'Текст со скобками "}]\\',
          },
          {
            type: 'mcpToolCall',
            result: { content: [{ text }], nested: [1, { text }] },
            status: 'failed',
          },
          {
            type: 'dynamicToolCall',
            contentItems: [{ type: 'inputText', text }],
            success: false,
          },
          {
            type: 'fileChange',
            changes: [{ path: 'a', diff: text }, { path: 'b', diff: 'малый' }],
          },
          {
            type: 'agentMessage',
            id: 'last',
            text,
            moderation: { reason: 'checked' },
          },
        ],
        id: 'ход',
        status: 'completed',
      },
    },
    method: 'turn/completed',
  };
  const expected = structuredClone(event);

  expected.params.turn.items[1].result = null;
  expected.params.turn.items[2].contentItems = null;
  expected.params.turn.items[3].changes[0].diff = null;

  for (const step of [1, 2, 7, 8192, 1_000_000]) {
    const bytes = Buffer.from(JSON.stringify(event));
    const preview = createCodexPreview(bytes);

    for (let offset = 0; offset < bytes.length; offset += step) {
      assert.equal(preview.write(bytes.subarray(offset, offset + step)), true);
    }

    assert.deepEqual(preview.finish(), expected);
  }
});

test('сокращение не применяется к RPC, неизвестным событиям и оборванным сообщениям', () => {
  const diff = 'x'.repeat(20_000);
  const params = {
    diff,
    threadId: 'поток',
    turnId: 'ход',
  };
  const event = { method: 'turn/diff/updated', params };

  for (const raw of [
    JSON.stringify({ ...event, id: 0 }),
    JSON.stringify({ ...event, id: 1 }).replace('"id"', '"\\u0069d"'),
    JSON.stringify({ ...event, result: {} }),
    JSON.stringify({ ...event, error: {} }),
    JSON.stringify({ method: 'item/tool/call', params }),
    JSON.stringify({ method: 'future/updated', params }),
    JSON.stringify({ method: 'turn/completed', params }),
    JSON.stringify({ method: 'item/completed', params: { item: { type: 'agentMessage', text: diff } } }),
    JSON.stringify(event).slice(0, -4),
  ]) {
    const preview = createCodexPreview(Buffer.alloc(32 * 1024));

    assert.equal(preview.write(Buffer.from(raw)) && !!preview.finish(), false);
  }
});

test('крупный снимок завершения требует владельца, номера хода и окончательного статуса', () => {
  const items = [{ type: 'commandExecution', aggregatedOutput: 'x'.repeat(20_000) }];
  const turn = {
    items,
    id: 'ход',
    status: 'completed',
  };

  for (const params of [
    { turn },
    { turn, threadId: '' },
    { turn: { ...turn, id: '' }, threadId: 'поток' },
    { turn: { ...turn, status: 'inProgress' }, threadId: 'поток' },
    { turn: { ...turn, status: undefined }, threadId: 'поток' },
  ]) {
    const preview = createCodexPreview(Buffer.alloc(32 * 1024));
    const raw = JSON.stringify({ method: 'turn/completed', params });

    assert.equal(preview.write(Buffer.from(raw)), true);
    assert.equal(preview.finish(), null);
  }
});

test('крупные превью допустимы только внутри известных уведомлений и до конца текущей строки', async () => {
  const stdout = new PassThrough();
  const previews = [];
  const ordinary = [];
  const small = JSON.stringify({ method: 'turn/diff/updated', params: { diff: 'a'.repeat(20_000) } });
  const part = Buffer.alloc(1024 * 1024, 0x62);

  readCodexLines(stdout, (line) => ordinary.push(line), assert.fail, (event) => previews.push(event));
  stdout.write(small + '\n{"method":"item/fileChange/patchUpdated","params":{"changes":[{"diff":"');

  for (let index = 0; index < 34; index += 1) {
    stdout.write(part);
  }

  stdout.end('","path":"после.txt"}],"itemId":"патч","turnId":"ход","threadId":"чат"}}');
  await once(stdout, 'end');

  assert.deepEqual(ordinary, [small]);
  assert.equal(previews.length, 1);
  assert.equal(previews[0].method, 'item/fileChange/patchUpdated');
  assert.deepEqual(previews[0].params.changes, [{ diff: null, path: 'после.txt' }]);
});

test('крупный RPC без LF и ответ агента без сокращаемых полей закрывают чтение', () => {
  const part = Buffer.alloc(LIMIT, 0x61);

  for (const prefix of [
    '{"id":3,"result":{"thread":{"turns":[{"text":"',
    '{"method":"item/completed","params":{"item":{"type":"agentMessage","text":"',
    '{"method":"item/tool/call","id":0,"params":{"arguments":"',
  ]) {
    const stdout = new PassThrough();
    const errors = [];

    readCodexLines(stdout, assert.fail, (error) => errors.push(error), assert.fail);
    stdout.write(prefix);
    stdout.write(part);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].code, 'CODEX_LINE_TOO_LARGE');
    assert.match(errors[0].message, /32 МиБ/);
    stdout.end('\n{}\n');
    assert.equal(errors.length, 1);
  }
});

test('разовый запрос Codex отклоняет длинную строку без LF и останавливает свой процесс', async () => {
  const child = new EventEmitter();
  let kills = 0;

  child.stdout = new PassThrough();
  child.stdin = new PassThrough();
  child.kill = () => {
    kills += 1;
  };

  const request = codexAppServerRequest('fixture', { method: 'model/list' }, {
    spawnProcess: () => child,
  });

  child.stdout.write('{"id":1,"result":{}}\n');
  child.stdout.write(Buffer.alloc(LIMIT + 1, 0x61));
  child.stdout.end('\n{"id":2,"result":{}}\n');

  const response = await request;

  assert.match(response.error.message, /32 МиБ/);
  assert.equal(kills, 1);
});
