import assert from 'node:assert/strict';
import test from 'node:test';

import { codexSessionSpeedNote } from '../../server/src/lib/executors/codex.ts';

test('Codex: заметка о базовой скорости сессии зависит от выбора чата', () => {
  const inherited = codexSessionSpeedNote('ultrafast', undefined);

  assert.equal(inherited.level, 'warn');
  assert.match(inherited.text, /Скорость сессии Codex — Ultrafast/);
  assert.match(inherited.text, /унаследована из config\.toml или сохранена в thread/);

  // Явный выбор перекрывает базовую скорость: человек видит расхождение без тревоги.
  const explicit = codexSessionSpeedNote('ultrafast', 'default');

  assert.equal(explicit.level, undefined);
  assert.match(explicit.text, /Базовая скорость сессии Codex — Ultrafast/);
  assert.match(explicit.text, /скоростью Обычная\.$/);

  const fastTurn = codexSessionSpeedNote('ultrafast', 'priority');

  assert.match(fastTurn.text, /скоростью Fast\.$/);
});

test('Codex: без расхождения скорости заметки нет', () => {
  assert.equal(codexSessionSpeedNote(null, undefined), null);
  assert.equal(codexSessionSpeedNote(undefined, 'fast'), null);
  assert.equal(codexSessionSpeedNote('', 'default'), null);
  assert.equal(codexSessionSpeedNote('default', undefined), null);
  assert.equal(codexSessionSpeedNote('ultrafast', 'ultrafast'), null);
  assert.equal(codexSessionSpeedNote('default', 'fast'), null);
  assert.equal(codexSessionSpeedNote('priority', 'priority'), null);
});

test('Codex: неизвестный native id показывается как есть', () => {
  const note = codexSessionSpeedNote('warp', undefined);

  assert.match(note.text, /Скорость сессии Codex — warp/);
});
