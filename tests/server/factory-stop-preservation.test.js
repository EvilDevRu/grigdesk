import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';

import { factoryDecisionFixture } from './helpers/factoryDecisionFixture.js';

for (const running of [true, false]) {
  test(`STOP-OPEN: ${running ? 'живой' : 'умерший'} прогон сохраняет открытую trusted attempt`,
    async (t) => {
      const f = await factoryDecisionFixture(t);
      const { registry } = await f.adapter.readRegistry('7');
      const before = await f.adapter.readTrustedAttempt('7', registry);
      const root = path.dirname(f.callsLog);
      const marker = path.join(root, 'stopped');
      const systemctl = path.join(root, 'bin', 'systemctl');
      const pointer = path.join(root, 'control', 'protocol-v2', 'tasks', 't7', 'active-attempt.json');
      const pointerBefore = await readFile(pointer, 'utf8');

      await writeFile(systemctl, '#!/usr/bin/env bash\n'
        + `printf '%s\\n' "$*" >> '${f.callsLog}'\n`
        + `touch '${marker}'\nexit 0\n`, { mode: 0o755 });
      t.mock.method(f.adapter, 'isDaemonAlive', () => running && !existsSync(marker));

      const response = await f.app.inject({ method: 'POST', url: '/api/tasks/7/stop' });
      const after = await f.adapter.readTrustedAttempt('7', registry);

      assert.equal(response.statusCode, 200);
      assert.equal(response.json().outcome, running ? 'stopped' : 'not_running');
      assert.ok(before, 'Фикстура прочитана настоящим trusted reader');
      assert.deepEqual(after, before, 'К5: Stop не меняет ledger и identity открытой попытки');
      assert.equal(after.terminal, null);
      assert.equal(await readFile(pointer, 'utf8'), pointerBefore);

      const calls = existsSync(f.callsLog) ? await readFile(f.callsLog, 'utf8') : '';

      assert.equal(calls, running ? '--user stop factory-t7\n' : '');
      assert.doesNotMatch(calls, /abandon|close|down|resume|retry/);
    });
}

test('Stop скрывает тишину до сигнала и отличает подтверждение от исчезновения процесса', async (t) => {
  const { app, adapter, callsLog } = await factoryDecisionFixture(t, { before: { node: 'build', state: 'ready' } });
  const root = path.dirname(callsLog);
  const projection = path.join(adapter.stateDir, 't7.pipeline');
  const systemctl = path.join(root, 'bin', 'systemctl');
  const signal = path.join(root, 'signal-sent');
  const release = path.join(root, 'release-stop');
  const logs = path.join(adapter.stateDir, 'logs', 'runs', 't7', 'BUILD', 'run-build');
  const journal = path.join(logs, 'events.jsonl');
  const stale = new Date(Date.now() - 20 * 60 * 1000);
  const original = await readFile(projection, 'utf8');
  const running = original.replace('GATE_ACCEPT=waiting', 'GATE_ACCEPT=pending')
    .replace('STALLED_HUMAN=1', 'STALLED_HUMAN=0')
    .replace('BUILD=done', 'BUILD=running') + 'ORCH_PID=123\nACTIVE_RUN_BUILD=run-build\nRESULT=human-rewind\n';

  await writeFile(projection, running);
  await writeFile(path.join(adapter.stateDir, 'logs', 't7.stages.log'), '2026-08-02 12:01:00 [t7] route: start\n');
  await mkdir(logs, { recursive: true });
  await writeFile(journal, '{}\n');
  await utimes(journal, stale, stale);
  await writeFile(systemctl, `#!/usr/bin/env bash\ntouch '${signal}'\n`
    + `for ((i=0; i<120; i++)); do [[ -e '${release}' ]] && exit 0; sleep .025; done\nexit 0\n`, { mode: 0o755 });
  t.mock.method(adapter, 'isDaemonAlive', (pid) => pid === '123' && !existsSync(release));

  const initial = await adapter.getTaskSummary('7');

  assert.ok(initial.silence?.sec >= 1200);
  assert.equal(initial.manualStop, null);

  const stop = Promise.resolve(app.inject({ method: 'POST', url: '/api/tasks/7/stop' }));

  try {
    for (let i = 0; i < 120 && !existsSync(signal); i += 1) {
      await pause(20);
    }

    assert.ok(existsSync(signal));

    const pending = await adapter.getTaskSummary('7');

    assert.equal(pending.manualStop, 'stopping');
    assert.equal(pending.silence, null);
  } finally {
    await writeFile(release, '');
  }

  assert.equal((await stop).json().outcome, 'stopped');

  const unconfirmed = await adapter.getTaskSummary('7');

  assert.equal(unconfirmed.manualStop, 'unconfirmed');
  assert.equal(unconfirmed.stall?.kind, 'crashed');
  assert.equal(unconfirmed.silence, null);

  await writeFile(projection, running.replace('ORCH_PID=123', 'ORCH_PID=\nSTOPPED_SIGNAL=1'));

  const stopped = await adapter.getTaskSummary('7');

  assert.equal(stopped.manualStop, 'stopped');
  assert.equal(stopped.stall, null);
  assert.equal(stopped.silence, null);
});
