import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import test from 'node:test';

import { routeFailure } from '../../server/src/lib/factoryRouteCli.ts';
import { readRunnerHandoff } from '../../server/src/lib/factoryRunnerHandoff.ts';
import { detectStall } from '../../server/src/lib/stall.ts';
import { factoryDecisionFixture } from './helpers/factoryDecisionFixture.js';

test('отказ MiniMax в конвейере подсказывает вход, версию или проверку изоляции', () => {
  const marker = '[FACTORY_ERROR=runner_preflight_unavailable RUNNERS=minimax] REASONS=minimax:';

  assert.match(routeFailure(marker + 'login')?.message, /minimax — .*mcode login --region global/u);
  assert.match(routeFailure(marker + 'version')?.message, /версия MiniMax Code/u);
  assert.match(routeFailure(marker + 'sandbox')?.message,
    /bubblewrap .*Linux .*Docker .*grigdesk-minimax:1/u);
  assert.doesNotMatch(routeFailure(marker + 'internal')?.message, /internal/u);
});

test('смена исполнителя сохраняет причину GLM в карточке и ответе продолжения', () => {
  const reason = '[FACTORY_ERROR=runner_preflight_unavailable RUNNERS=glm] REASONS=glm:access_mode';
  const route = routeFailure(reason);
  const stall = detectStall({
    registry: { STALLED_HUMAN: '1' },
    daemonAlive: false,
    logText: `2026-12-03 19:39:23 [t9] route: ASTRA_REVIEW: runner_selection_unavailable — ${reason}`,
  });

  assert.equal(route?.error, 'runner_preflight_unavailable');
  assert.deepEqual(route?.runners, ['glm']);
  assert.match(route?.message, /glm — профиль этапа не передал режим API или Coding Plan/u);
  assert.equal(stall?.stage, 'ASTRA_REVIEW');
  assert.equal(stall?.presentation?.details?.what, 'glm — профиль этапа не передал режим API или Coding Plan');
});

test('сервер продолжает только точный переход и сохраняет отказ одноразового запуска', {
  skip: process.platform !== 'linux',
  timeout: 20_000,
}, async (t) => {
  const fixture = await factoryDecisionFixture(t, { before: { node: 'build', state: 'ready' } });
  const control = fixture.adapter.controlDir;
  const directory = path.join(control, 'runner-handoffs');
  const receipt = path.join(directory, 't7.json');
  const log = path.join(fixture.adapter.stateDir, 'logs', 't7.stages.log');
  const entry = {
    attempt: 'a_0123456789abcdef0123456789abcdef',
    profile: 'demo',
    node: 'build',
    stage: 'BUILD',
    head: '0'.repeat(64),
    provider: 'glm',
    pid: process.pid,
    transport: 'systemd',
  };

  await fs.mkdir(directory, { mode: 0o700 });
  await fs.writeFile(log, '');
  await fs.writeFile(receipt, JSON.stringify(entry), { mode: 0o600 });
  await eventually(async () => (await readRunnerHandoff(control, '7')) === null);

  const calls = async () => (await fs.readFile(fixture.callsLog, 'utf8').catch(() => ''))
    .split('\n').filter((line) => line.includes('7 resume '));

  assert.deepEqual(await calls(), []);

  entry.head = 'c'.repeat(64);
  await fs.writeFile(receipt, JSON.stringify(entry), { mode: 0o600 });
  await eventually(async () => (await fs.readFile(log, 'utf8')).includes('BUILD: runner_selection_unavailable'));

  const launches = await calls();

  assert.equal(launches.length, 1, launches.join('\n'));
  assert.ok(launches[0].includes(`FACTORY_RUNNER_HANDOFF_HEAD=${entry.head}`));
  assert.equal(await readRunnerHandoff(control, '7'), null);
});

/**
 * Опрос ограничен одним падением теста, чтобы ошибка watcher не зависала до таймаута процесса.
 * Условие читает конечный эффект, поэтому тест не зависит от порядка событий файловой системы.
 */
async function eventually(condition) {
  for (let step = 0; step < 60; step += 1) {
    if (await condition()) return;

    await pause(100);
  }

  assert.fail('состояние перехода не получено');
}
