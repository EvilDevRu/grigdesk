import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  checkFilesReadability,
  collectFilesReadability,
  introducedFindings,
} from '../../server/scripts/check-code-readability.mjs';

/**
 * Проверки сравнивают отчёт с пустой версией файла. Временный репозиторий
 * позволяет убедиться, что проверяется и команда с явным путём к исходнику.
 */
function checkSource(t, source) {
  const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'grigdesk-readability-'));

  t.after(() => fs.rmSync(repoRoot, { recursive: true, force: true }));
  fs.writeFileSync(path.join(repoRoot, 'fixture.ts'), source);

  const report = checkFilesReadability(['fixture.ts'], { repoRoot, all: true });

  return [...report.parseErrors, ...report.findings.map((item) => item.rule)];
}

test('readability guard ловит плотные blocks, members и отсутствие логических отступов', (t) => {
  const errors = checkSource(t, `
const options = { first: 1, second: 2, third: 3 };
function choose(value: number): number {
  const next = value + 1;
  if (next > 2) return next;
  const doubled = next * 2;
  if (doubled > 8) return doubled;
  return next;
}
`).join('\n');

  assert.match(errors, /packed-members/);
  assert.match(errors, /unbraced-control/);
  assert.match(errors, /logical-spacing/);
  assert.match(errors, /function-explanation/);
});

test('readability guard принимает визуальные группы и содержательное пояснение', (t) => {
  const errors = checkSource(t, `
const options = {
  first: 1,
  second: 2,
  third: 3,
};

/**
 * Выбирает безопасное значение после двух независимых ограничений.
 * Отдельные проверки сохраняют понятный порядок правил предметной области.
 */
function choose(value: number): number {
  const next = value + 1;

  if (next > 2) {
    return next;
  }

  const doubled = next * 2;

  if (doubled > 8) {
    return doubled;
  }

  return next;
}
`);

  assert.deepEqual(errors, []);
});

test('проверка по списку файлов видит JS и серверный TS', () => {
  const store = `
/** Одна строка — этого мало для нетривиальной функции. */
export function load(store) {
  const first = store.first;
  const second = store.second;
  const sum = first + second;

  return sum;
}
`;
  const server = `
export function pick(value: number): number {
  if (value > 2) return value;
  return 0;
}
`;
  const report = collectFilesReadability([
    { file: 'server/scripts/example.js', source: store },
    { file: 'server/src/lib/example.ts', source: server },
  ]);
  const rules = (file) => Object.keys(report.findings[file] || {}).sort();
  const lineOf = (source, text) => source.split('\n').findIndex((line) => line.includes(text)) + 1;

  assert.deepEqual(rules('server/scripts/example.js'), ['function-explanation']);
  assert.deepEqual(
    rules('server/src/lib/example.ts'),
    ['function-explanation', 'logical-spacing', 'unbraced-control'],
  );
  assert.deepEqual(
    Object.values(report.locations['server/scripts/example.js']['function-explanation']),
    [[lineOf(store, 'export function load')]],
  );

});

test('в изменённом файле прежний долг не мешает, а новая функция без пояснения — нарушение', () => {
  const before = `
function legacy(value) {
  if (value) return 1;
  return 2;
}
${'const long = 1; // '.padEnd(120, 'x')}
`;
  const after = `
// Сдвиг строк вниз не делает старую длинную строку новым нарушением.

function legacy(value) {
  if (value) return 1;
  return 2;
}
${'const long = 1; // '.padEnd(120, 'x')}

/** Одна строка. */
function added(value) {
  const first = value + 1;
  const second = first * 2;
  const third = second - 3;

  return third;
}
`;
  const introduced = introducedFindings(
    collectFilesReadability([{ file: 'server/src/example.ts', source: after }]),
    collectFilesReadability([{ file: 'server/src/example.ts', source: before }]),
  );

  const addedLine = after.split('\n').indexOf('function added(value) {') + 1;

  assert.deepEqual(
    introduced.map(({ file, rule, lines }) => [file, rule, lines]),
    [['server/src/example.ts', 'function-explanation', [addedLine]]],
  );
});
