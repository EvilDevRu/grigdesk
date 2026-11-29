import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { readDarwinGoRunnerBinding } from '../../server/src/lib/factoryDarwinRunnerState.ts';

test('Darwin Go runner must match the protected capability and attempt', {
  skip: !process.getuid,
}, async (t) => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'gd-runner-binding-')));
  const runner = path.join(root, 'runner-processes');
  const runs = path.join(root, 'runs/t42');

  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(runner, { mode: 0o700 });
  await fs.mkdir(runs, { mode: 0o700, recursive: true });

  const attempt = 'a_' + 'a'.repeat(32);
  const boot = 'eb3432da-bdad-4cb6-b8e4-a9b6ab1e51c4';
  const owner = { Boot: boot, Group: 77, PID: 77, PPID: 49, Session: 77,
    Start: '1795904000000001', State: 'R', UID: process.getuid!() };
  const actual = { provider: 'codex', run: { id: 'fixture-go', epoch: 1 }, model: 'model', effort: 'high' };
  const id = { Attempt: attempt, Epoch: 1, ID: actual.run.id, LoopRole: '', Node: 'build',
    Profile: 'demo-profile', Stage: 'BUILD', Task: '42' };
  const record = path.join(runner, 't42.go.json');
  const capability = path.join(runs, 'BUILD.active');
  const fields = ['SCHEMA=1', 'RUN_ID=fixture-go', 'EPOCH=1', 'TOKEN_HASH=' + 'f'.repeat(64), 'STATE=active',
    `ATTEMPT_ID=${attempt}`, 'NODE=build', 'PROFILE=demo-profile', ''];

  assert.equal(await readDarwinGoRunnerBinding(root, '42'), null);
  await fs.writeFile(record, JSON.stringify({ Schema: 1, ID: id, Node: 'build', Owner: owner, Actual: actual }),
    { mode: 0o600 });
  await fs.writeFile(capability, fields.join('\n'), { mode: 0o600 });

  assert.deepEqual(await readDarwinGoRunnerBinding(root, '42'), {
    attempt, bootId: boot, parent: 49, profile: 'demo-profile', stage: 'BUILD', runId: 'fixture-go',
    epoch: '1', runner: 'codex', pid: 77, pgid: 77, sid: 77, starttime: owner.Start,
  });

  const other = 'a_' + 'b'.repeat(32);

  await fs.writeFile(capability, fields.join('\n').replace(attempt, other));
  await assert.rejects(readDarwinGoRunnerBinding(root, '42'), /factory_runner_binding_changed/u);
});
