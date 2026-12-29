import assert from 'node:assert/strict';
import test from 'node:test';

import {
  applyGeneratedChatTitle,
  chatTitleFromMessage,
  firstMessageTitle,
  provisionalChatTitle,
  shouldRequestChatTitle,
} from '../../web/src/shared/chatTitle.ts';

test('первый запрос даёт связный отрывок до 60 символов', () => {
  assert.equal(
    chatTitleFromMessage('Пожалуйста, добавь автоматическое название чата по первому запросу'),
    'Пожалуйста, добавь автоматическое название чата по первому…',
  );
  assert.equal(
    chatTitleFromMessage('Please implement OAuth callback race protection'),
    'Please implement OAuth callback race protection',
  );
});

test('технологии и имена файлов не разваливаются на несколько слов', () => {
  assert.equal(
    chatTitleFromMessage('Исправь C++ parser в web/src/parser.cpp'),
    'Исправь C++ parser в web/src/parser.cpp',
  );
  assert.equal(chatTitleFromMessage('Docker compose'), 'Docker compose');
});

test('предварительный заголовок сохраняет глагол, подписи ссылок и символы Unicode', () => {
  const text = '## Проверь **импорт**\n\n- [отчёта](https://example.test/a) в `app.ts`';

  assert.equal(chatTitleFromMessage(text), 'Проверь импорт отчёта в app.ts');
  assert.equal(chatTitleFromMessage('🚀'.repeat(60)), '🚀'.repeat(60));
  assert.equal(chatTitleFromMessage('🚀'.repeat(61)), '🚀'.repeat(59) + '…');
});

test('автоназвание не перетирает ручное имя или уже начатый чат', () => {
  assert.equal(shouldRequestChatTitle({ title: '', messages: [] }), true);
  assert.equal(firstMessageTitle(
    { title: 'Ручное название чата', messages: [] },
    'Добавь экспорт отчёта',
  ), '');
  assert.equal(firstMessageTitle(
    { title: '', messages: [{ role: 'user', text: 'Первый запрос' }] },
    'Второй запрос',
  ), '');
});

test('первый ход привязанного чата берёт имя из задачи', () => {
  const session = { taskId: '1234', title: '', messages: [] };

  assert.equal(shouldRequestChatTitle(session), false);
  assert.equal(firstMessageTitle(session, 'Проверь экспорт отчёта'), '');
});

test('семантическое имя заменяет только временный заголовок', () => {
  const provisional = provisionalChatTitle('Добавь автоматическое название чата');
  const session = { title: provisional };
  assert.equal(applyGeneratedChatTitle(session, 'Автоназвание Чатов Запросом', provisional), true);
  assert.equal(session.title, 'Автоназвание Чатов Запросом');

  session.title = 'Моё ручное название';
  assert.equal(applyGeneratedChatTitle(session, 'Другое Имя Чата', provisional), false);
  assert.equal(session.title, 'Моё ручное название');
});

test('чат только с вложением получает понятное имя', () => {
  assert.equal(firstMessageTitle(
    { title: '', messages: [] },
    '',
    [{ name: 'screen.png' }],
  ), 'Чат с вложением');
});
