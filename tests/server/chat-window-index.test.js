import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import test from 'node:test';

import { historyWindowCursor } from '../../server/src/lib/chat/historyWindow.ts';
import { sha256 } from '../../shared/node/hash.ts';
import { chatPath, jsonRequest, listFixture, readChat, sampleChat, writeChat } from './helpers/chat-list.js';

const url = '/api/chat/store/chat/indexed?window=1';

/**
 * Размер истории превышает несколько страниц. Вложенное поле messages,
 * кавычки и многобайтные символы проверяют смещения в байтах исходного файла.
 */
function archive() {
  return sampleChat('indexed', {
    extra: { messages: ['вложение'] },
    messages: Array.from({ length: 130 }, (_, index) => ({
      role: 'assistant',
      text: 'Строка "],[" № ' + index + ' 🚀',
      steps: [{
        k: 'res',
        text: 'Ответ\n'.repeat(650),
      }],
    })),
  });
}

/**
 * Полное чтение может идти через путь или уже открытый дескриптор.
 * Измеряем объём независимо от скорости машины и дискового кэша ОС.
 */
function countReads(t, path, { short = false } = {}) {
  let total = 0;
  let full = 0;
  const open = fs.open;
  const readFile = fs.readFile;

  t.mock.method(fs, 'readFile', async (file, ...args) => {
    if (file === path) {
      full += 1;
    }

    return readFile(file, ...args);
  });
  t.mock.method(fs, 'open', async (file, ...args) => {
    const handle = await open(file, ...args);

    if (file === path) {
      const read = handle.read.bind(handle);
      const readAll = handle.readFile.bind(handle);

      t.mock.method(handle, 'readFile', (...params) => {
        full += 1;

        return readAll(...params);
      });
      t.mock.method(handle, 'read', async (buffer, offset, length, position) => {
        const result = await read(buffer, offset, short ? length - 1 : length, position);

        total += result.bytesRead;

        return result;
      });
    }

    return handle;
  });

  return () => ({
    total,
    full,
  });
}

test('повторное открытие и ранняя порция читают только запрошенные сообщения', async (t) => {
  const chat = archive();
  const fixture = await listFixture(t, [chat]);
  const path = chatPath(fixture, chat);

  await jsonRequest(fixture.app, 'GET', '/api/chat/store/list?page=1');

  const source = await fs.readFile(path);
  const latest = await jsonRequest(fixture.app, 'GET', url);
  const reads = countReads(t, path);
  const again = await jsonRequest(fixture.app, 'GET', url);
  const older = await jsonRequest(fixture.app, 'GET', url + '&limit=3&before=' + latest.window.before);

  assert.deepEqual(again, latest);
  assert.equal(older.window.end, latest.window.offset);
  assert.equal(older.chat.messages.length, 3);

  for (const page of [latest, older]) {
    const { offset, end } = page.window;

    assert.equal(page.version, sha256(source));
    assert.equal(page.window.baseHash, sha256(JSON.stringify(chat.messages)));
    assert.equal(page.window.prefixHash, sha256(JSON.stringify(chat.messages.slice(0, offset))));
    assert.equal(page.window.before, historyWindowCursor(chat, offset));
    assert.deepEqual(page.chat.messages, chat.messages.slice(offset, end));
  }

  assert.equal(reads().full, 0);
  assert.ok(reads().total <= 2 * 256 * 1024);
});

test('замена с тем же размером и временем меняет старые шаги и отклоняет курсор', async (t) => {
  const chat = archive();
  const fixture = await listFixture(t, [chat]);
  const first = await jsonRequest(fixture.app, 'GET', url);
  const file = chatPath(fixture, chat);
  const original = await fs.stat(file);
  const current = await readChat(fixture, chat);

  current.messages[0].steps[0].text = 'Право\n'.repeat(650);
  await fs.writeFile(file + '.new', JSON.stringify(current));
  await fs.utimes(file + '.new', original.atime, original.mtime);
  await fs.rename(file + '.new', file);

  assert.equal((await fs.stat(file)).size, original.size);
  await jsonRequest(fixture.app, 'GET', '/api/chat/store/head/indexed');

  const changed = await fixture.app.inject(url + '&before=' + first.window.before);

  assert.equal(changed.statusCode, 409);
  assert.equal(changed.json().error, 'chat_window_changed');

  const next = await jsonRequest(fixture.app, 'GET', url);

  assert.notEqual(next.version, first.version);
  assert.notEqual(next.window.baseHash, first.window.baseHash);

  await fs.unlink(file);
  assert.equal((await fixture.app.inject(url)).statusCode, 404);
});

test('форматирование файла, добавление после курсора и очистка сохраняют правила окна', async (t) => {
  const chat = archive();
  const fixture = await listFixture(t, [chat]);
  const first = await jsonRequest(fixture.app, 'GET', url);
  const current = await readChat(fixture, chat);

  current.messages.push({
    role: 'user',
    text: 'Продолжение',
  });
  current.title = 'Новое название';
  await fs.writeFile(chatPath(fixture, chat), JSON.stringify(current, null, 2));

  const earlier = await jsonRequest(fixture.app, 'GET', url + '&before=' + first.window.before);

  assert.equal(earlier.window.baseHash, first.window.baseHash);
  assert.equal(earlier.window.total, current.messages.length);
  assert.equal(earlier.chat.title, current.title);
  assert.equal(earlier.window.end, first.window.offset);

  current.mobileHistoryEpoch = 1;
  await writeChat(fixture, current);

  const reset = await fixture.app.inject(url + '&before=' + first.window.before);

  assert.equal(reset.statusCode, 409);
  assert.equal(reset.json().error, 'chat_window_changed');
});

test('отметка прочтения обновляет шапку и сохраняет индекс для прокрутки', async (t) => {
  const chat = archive();

  chat.unread = true;

  const fixture = await listFixture(t, [chat]);
  const path = chatPath(fixture, chat);

  await jsonRequest(fixture.app, 'GET', '/api/chat/store/list?page=1');

  const first = await jsonRequest(fixture.app, 'GET', url);
  const reads = countReads(t, path);
  const saved = await jsonRequest(fixture.app, 'PATCH', '/api/chat/store/chat/indexed', {
    expectedRevision: first.chat.revision,
    patch: { unread: false },
  });
  const full = reads().full;

  assert.ok(full <= 2, 'достаточно чтений писателя и новой шапки без отдельного чтения для рассылки');

  const earlier = await jsonRequest(fixture.app, 'GET', url + '&before=' + first.window.before);

  assert.equal(earlier.chat.unread, false);
  assert.equal(earlier.chat.revision, first.chat.revision + 1);
  assert.equal(earlier.window.baseHash, first.window.baseHash);
  assert.equal(earlier.version, saved.head.version);
  assert.equal(reads().full, full);
});

test('при коротком чтении диапазона сервер возвращает страницу из целого снимка', async (t) => {
  const chat = archive();
  const fixture = await listFixture(t, [chat]);

  await jsonRequest(fixture.app, 'GET', '/api/chat/store/list?page=1');

  const first = await jsonRequest(fixture.app, 'GET', url);
  const reads = countReads(t, chatPath(fixture, chat), { short: true });
  const again = await jsonRequest(fixture.app, 'GET', url);

  assert.ok(reads().total > 0);
  assert.equal(reads().full, 1);
  assert.deepEqual(again, first);
});

test('крупный ответ приходит целиком, тема старого чата берётся из первой реплики', async (t) => {
  const chat = archive();

  chat.title = 'Новый чат';
  chat.messages[0] = {
    role: 'user',
    text: 'Первая просьба',
  };
  chat.messages.at(-1).steps[0].text = 'Тест'.repeat(40000);

  const fixture = await listFixture(t, [chat]);

  await jsonRequest(fixture.app, 'GET', '/api/chat/store/list?page=1');

  const first = await jsonRequest(fixture.app, 'GET', url);
  const reads = countReads(t, chatPath(fixture, chat));
  const second = await jsonRequest(fixture.app, 'GET', url);
  const older = await jsonRequest(fixture.app, 'GET', url + '&before=' + first.window.before);
  const invalid = await fixture.app.inject(url + '&before=invalid');

  assert.deepEqual(first.chat.messages, chat.messages.slice(-1));
  assert.deepEqual(second, first);
  assert.equal(first.chat.title, 'Первая просьба');
  assert.equal(older.chat.title, first.chat.title);
  assert.equal(older.window.end, chat.messages.length - 1);
  assert.equal(invalid.statusCode, 400);
  assert.equal(invalid.json().error, 'bad_chat_cursor');
  assert.equal(reads().full, 0);
});
