import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { FactoryStateAdapter, startRefusedReason } from '../../server/src/adapters/factoryState.ts';

// Отказ запуска из реестра движка: resume поверх незакрытого исполнения погас,
// ORCH_PID пуст, маркер START_REFUSED остался. Сводка обязана показать «запуск
// отклонён» вместо вечного «запускается», покаprepare нового запуска не сотрёт маркер.

const NOW = String(Date.now());

function registry(extra = {}) {
  return [
    'PROFILE=demo',
    'ROUTE=feature',
    'RUN_PROTOCOL=2',
    'ATTEMPT_ID=a_0123456789abcdef0123456789abcdef',
    `ORCH_PID=`,
    `ORCH_STARTED_AT_MS=${NOW}`,
    'STALLED_HUMAN=0',
    'STOPPED_SIGNAL=0',
    `START_REFUSED=stale_execution`,
    ...Object.entries(extra).map(([key, value]) => `${key}=${value}`),
    '',
  ].join('\n');
}

async function fixture(t, text) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'grigdesk-start-refused-'));
  const stateDir = path.join(root, 'state');
  await mkdir(path.join(stateDir, 'logs'), { recursive: true });
  await writeFile(path.join(stateDir, 't7.pipeline'), text);
  const adapter = new FactoryStateAdapter({ stateDir, profilesDir: path.join(root, 'profiles') });
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  return adapter;
}

test('startRefusedReason читает маркер при мёртвом оркестраторе и открытой попытке', () => {
  const registry = { START_REFUSED: 'stale_execution', ORCH_PID: '', ORCH_STARTED_AT_MS: NOW };
  assert.equal(startRefusedReason(registry, { terminal: false, live: false }), 'stale_execution');
});

test('маркер не выдаётся за отказ при живом оркестраторе или закрытой попытке', () => {
  const base = { START_REFUSED: 'stale_execution', ORCH_PID: '', ORCH_STARTED_AT_MS: NOW };
  assert.equal(startRefusedReason(base, { terminal: false, live: true }), null);
  assert.equal(startRefusedReason(base, { terminal: true, live: false }), null);
});

test('без маркера или без времени подготовки причины нет', () => {
  assert.equal(startRefusedReason({
    START_REFUSED: '', ORCH_PID: '', ORCH_STARTED_AT_MS: NOW,
  }, { terminal: false, live: false }), null);
  assert.equal(startRefusedReason({
    START_REFUSED: 'stale_execution', ORCH_PID: '',
  }, { terminal: false, live: false }), null);
  assert.equal(startRefusedReason({
    START_REFUSED: 'stale_execution', ORCH_PID: '', ORCH_STARTED_AT_MS: '0',
  }, { terminal: false, live: false }), null);
});

test('сводка карточки различает «запуск отклонён» и обычное состояние', async (t) => {
  const refused = await fixture(t, registry());
  assert.equal((await refused.getTaskSummary('7')).startRefused, 'stale_execution');

  // Пока сервер сам передаёт ход продолжению, прежний маркер отказа подавлен.
  const handing = await fixture(t, registry());
  const release = handing.beginHandoff('7');
  try {
    assert.equal((await handing.getTaskSummary('7')).startRefused, null);
  } finally {
    release();
  }

  const completed = await fixture(t, registry({ RESULT: 'completed' }));
  assert.equal((await completed.getTaskSummary('7')).startRefused, null);

  const ordinary = await fixture(t, registry({ START_REFUSED: '' }));
  assert.equal((await ordinary.getTaskSummary('7')).startRefused, null);
});
