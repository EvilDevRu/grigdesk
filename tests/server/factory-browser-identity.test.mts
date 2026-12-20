import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';

import { requestBrowserSocket } from '../../server/src/lib/browser/browserSocket.ts';
import { browserRelaySocket } from '../../server/src/lib/browser/factoryBrowserRuntime.ts';
import { real, serverBrowserFixture, serverBrowserSite } from './helpers/browserServer.mts';
import { writeFactoryLedger } from '../helpers/factoryLedgerFixture.mjs';
import {
  decodeBrowserBinding, readBrowserBinding, removeBrowserBinding,
} from '../../server/src/lib/browser/factoryBrowserBinding.ts';
import {
  factoryBrowserOwner, publishFactoryBrowserBinding,
} from '../../server/src/lib/browser/factoryBrowserIdentity.ts';

import type { BrowserRunProof } from '../../server/src/lib/browser/factoryBrowserBinding.ts';
import type { TrustedBrowserAttempt } from '../../server/src/lib/browser/factoryBrowserTrusted.ts';

const ATTEMPT = `a_${'a'.repeat(32)}`;
const NEXT_ATTEMPT = `a_${'b'.repeat(32)}`;
const BOOT_ID = '11111111-1111-4111-8111-111111111111';

/**
 * Управляемый barrier замораживает ровно нужный await без таймеров.
 * Изменение authority происходит после entered и до release.
 */
function barrier() {
  let enter = () => {};
  let release = () => {};
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });

  return {
    enter,
    release,
    entered,
    waiting
  };
}

/**
 * /proc format включает comm с пробелом и скобками: split по первому пробелу неверен.
 * Нужные индексы после последней скобки: state0, pgrp2, session3, starttime19.
 */
function procStat(pid: number, starttime: string, state = 'S'): string {
  const fields = Array<string>(22).fill('0');

  fields[0] = state;
  fields[1] = '1';
  fields[2] = String(pid);
  fields[3] = String(pid);
  fields[19] = starttime;

  return `${pid} (fixture ) worker) ${fields.join(' ')}\n`;
}

/**
 * Fixture не читает личный runtime и создаёт control вне provider-writable state.
 * Изменяемые closures дают детерминированные stale/death/PID-reuse сценарии.
 */
async function fixture(t: TestContext, stage = 'CHECK') {
  const home = await mkdtemp(path.join(await realpath(os.tmpdir()), 'browser-authority-'));
  const root = path.join(home, 'control');

  t.after(() => rm(home, { recursive: true, force: true }));

  const proof: BrowserRunProof = {
    task: '77',
    stage,
    runId: 'run-a',
    epoch: '2',
    attemptId: ATTEMPT,
    token: 'fixture-token-with-private-authority',
  };
  const tokenHash = createHash('sha256').update(proof.token).digest('hex');
  const active = path.join(root, `runs/t77/${stage}.active`);
  const live = path.join(root, 'runner-processes/t77.active');

  await mkdir(path.dirname(active), { recursive: true, mode: 0o700 });
  await mkdir(path.dirname(live), { recursive: true, mode: 0o700 });
  await writeFile(active, `SCHEMA=1\nRUN_ID=run-a\nEPOCH=2\nTOKEN_HASH=${tokenHash}\nSTATE=active\n`,
    { mode: 0o600 });
  await writeFile(live, `SCHEMA=1\nTASK=77\nSTAGE=${stage}\nRUN_ID=run-a\nEPOCH=2\n`
    + 'RUNNER=codex\nPID=1234\nPGID=1234\nSESSION=1234\nSTARTTIME=987\nSTATE=active\n',
  { mode: 0o600 });

  let trusted: TrustedBrowserAttempt = {
    task: '77',
    attempt: ATTEMPT,
    profile: 'fixture',
    catalogHash: 'c'.repeat(64),
    route: 'feature',
    routeHash: 'd'.repeat(64),
    node: stage.toLowerCase(),
    runKey: stage,
    sequence: 8,
    headEventHash: 'e'.repeat(64),
    identity: 'head-a',
  };
  let processText = procStat(1234, '987');
  let bootId = BOOT_ID;
  let dead = false;
  let denied = false;
  let hook: (() => Promise<void>) | null = null;
  const port = {
    controlRoot: root,
    processes: {
      bootId: async () => bootId,
      stat: async () => {
        if (dead) {
          throw Object.assign(new Error('missing'), { code: 'ENOENT' });
        }

        return processText;
      },
    },
    trusted: async () => {
      if (denied) {
        throw new Error('browser_run_stale');
      }

      const snapshot = structuredClone(trusted);
      const current = hook;

      hook = null;

      if (current) {
        await current();
      }

      return snapshot;
    },
  };

  await publishFactoryBrowserBinding(port, proof);

  return {
    home,
    root,
    proof,
    port,
    active,
    live,
    setTrusted: (patch: Partial<TrustedBrowserAttempt>) => {
      trusted = { ...trusted, ...patch };
    },
    setProcess: (value: string) => {
      processText = value;
    },
    setBoot: (value: string) => {
      bootId = value;
    },
    die: () => {
      dead = true;
    },
    deny: () => {
      denied = true;
    },
    defer: (gate: ReturnType<typeof barrier>) => {
      hook = async () => {
        gate.enter();
        await gate.waiting;
      };
    },
  };
}

test('BR17-A: binding связывает secret/run/current visit и не содержит token', async (t) => {
  const f = await fixture(t);
  const owner = await factoryBrowserOwner(f.port, f.proof);

  assert.deepEqual(owner, {
    kind: 'task',
    key: '77',
    projectId: 'fixture',
    attemptId: ATTEMPT
  });

  const text = await readFile(path.join(f.root, 'browser-runs/t77/run-a.json'), 'utf8');

  assert.equal(text.includes(f.proof.token), false);
  await assert.rejects(() => factoryBrowserOwner(f.port, { ...f.proof, token: 'forged' }),
    /browser_run_stale/u);
  await assert.rejects(() => factoryBrowserOwner(f.port, { ...f.proof, owner: 'task:victim' }),
    /browser_run_stale/u);
  await assert.rejects(() => publishFactoryBrowserBinding(f.port, f.proof));
  assert.deepEqual(await factoryBrowserOwner(f.port, f.proof), owner);
});

test('BR17-GO: native запись браузерного запуска связывает точную попытку', async (t) => {
  const f = await fixture(t);
  const legacy = await readFile(f.active, 'utf8');
  const scope = `ATTEMPT_ID=${ATTEMPT}\nLOOP_ROLE=lead\n`;
  const node = f.proof.stage.toLowerCase();

  await removeBrowserBinding(f.root, f.proof);
  await writeFile(f.active, legacy + scope + `NODE=${node}\nPROFILE=fixture\n`);
  await publishFactoryBrowserBinding(f.port, f.proof);
  assert.equal((await factoryBrowserOwner(f.port, f.proof)).attemptId, ATTEMPT);

  for (const stale of ['NODE=foreign\nPROFILE=fixture\n', `NODE=${node}\nPROFILE=foreign\n`]) {
    await removeBrowserBinding(f.root, f.proof);
    await writeFile(f.active, legacy + scope + stale);
    await assert.rejects(() => publishFactoryBrowserBinding(f.port, f.proof), /browser_run_stale/u);
  }

  await writeFile(f.active, legacy + `ATTEMPT_ID=${NEXT_ATTEMPT}\n`);
  await assert.rejects(() => factoryBrowserOwner(f.port, f.proof), /browser_run_stale/u);
});

test('BR17-PARENTS: небезопасные родители дают stale до чтения trusted cursor', async (t) => {
  const f = await fixture(t, 'BROWSER');
  const trusted = f.port.trusted;
  let trustedReads = 0;

  f.port.trusted = async () => {
    trustedReads += 1;

    return trusted();
  };

  for (const directory of [path.join(f.root, 'runs'), path.dirname(f.active)]) {
    await removeBrowserBinding(f.root, f.proof);
    await chmod(directory, 0o775);
    trustedReads = 0;

    await assert.rejects(() => publishFactoryBrowserBinding(f.port, f.proof), /browser_run_stale/u);
    assert.equal(trustedReads, 0, 'отказ происходит раньше trusted и matches');
    await chmod(directory, 0o700);
    await publishFactoryBrowserBinding(f.port, f.proof);
    assert.equal((await factoryBrowserOwner(f.port, f.proof)).kind, 'task');
  }
});

test('BR17-UMASK: writer движка закрывает новые и прежние runs-каталоги до publish', async (t) => {
  const f = await fixture(t, 'BROWSER');
  const { task, stage, runId } = f.proof;

  await mkdir(path.join(f.home, 'state'), { mode: 0o700 });
  execFileSync(process.execPath, [
    'tests/engine/fixtures/routes-publish.mjs', path.join(f.home, 'routes'),
  ]);

  const attempt = writeFactoryLedger(f.home, 'begin', {
    task,
    profile: 'demo-profile',
    route: 'debug',
  });

  f.setTrusted({ attempt, sequence: 9 });
  await removeBrowserBinding(f.root, f.proof);
  f.proof.attemptId = attempt;
  f.proof.epoch = '1';
  await writeFile(f.live, (await readFile(f.live, 'utf8')).replace('EPOCH=2', 'EPOCH=1'));
  await unlink(f.active);
  await chmod(path.join(f.root, 'runs'), 0o775);
  await chmod(path.dirname(f.active), 0o775);

  for (const directories of ['existing', 'new']) {
    if (directories === 'new') {
      await removeBrowserBinding(f.root, f.proof);
      await rm(path.join(f.root, 'runs'), { recursive: true });
    }

    // Запись выполняется синхронно дочерней Go-командой. Возвращаем
    // режим процесса до следующего await, включая отказ запуска.
    const previous = process.umask(0o002);

    try {
      f.proof.token = writeFactoryLedger(f.home, 'begin-run', {
        task,
        attempt,
        stage,
        run: runId,
      });
    } finally {
      process.umask(previous);
    }

    await publishFactoryBrowserBinding(f.port, f.proof);
    assert.equal((await readBrowserBinding(f.root, f.proof)).sequence, 9, directories);
    assert.equal((await factoryBrowserOwner(f.port, f.proof)).attemptId, attempt);
  }
});

test('BR17-B: смена attempt внутри trusted await отвергает старый proof', async (t) => {
  const f = await fixture(t);
  const gate = barrier();

  f.defer(gate);

  const pending = factoryBrowserOwner(f.port, f.proof);
  const rejected = assert.rejects(pending, /browser_run_stale/u);

  await gate.entered;
  f.setTrusted({ attempt: NEXT_ATTEMPT, identity: 'new-attempt' });
  gate.release();
  await rejected;
});

test('BR17-C: тот же node после rewind с новым visit не получает старый run', async (t) => {
  const f = await fixture(t);
  const gate = barrier();

  f.defer(gate);

  const pending = factoryBrowserOwner(f.port, f.proof);
  const rejected = assert.rejects(pending, /browser_run_stale/u);

  await gate.entered;
  f.setTrusted({
    sequence: 10,
    headEventHash: 'f'.repeat(64),
    identity: 'new-visit'
  });
  gate.release();
  await rejected;
});

test('BR17-D: переход cursor в другой node внутри await закрывает run', async (t) => {
  const f = await fixture(t);
  const gate = barrier();

  f.defer(gate);

  const rejected = assert.rejects(factoryBrowserOwner(f.port, f.proof), /browser_run_stale/u);

  await gate.entered;
  f.setTrusted({
    node: 'build',
    runKey: 'BUILD',
    identity: 'cursor-build'
  });
  gate.release();
  await rejected;
});

test('BR17-D2: terminal или forbid при повторном trusted read закрывает run', async (t) => {
  const f = await fixture(t);
  const gate = barrier();

  f.defer(gate);

  const rejected = assert.rejects(factoryBrowserOwner(f.port, f.proof), /browser_run_stale/u);

  await gate.entered;
  f.deny();
  gate.release();
  await rejected;
});

test('BR17-E: death и PID reuse внутри await закрывают доступ', async (t) => {
  for (const mode of ['death', 'reuse', 'zombie', 'boot'] as const) {
    await t.test(mode, async (sub) => {
      const f = await fixture(sub);
      const gate = barrier();

      f.defer(gate);

      const rejected = assert.rejects(factoryBrowserOwner(f.port, f.proof), /browser_run_stale/u);

      await gate.entered;

      if (mode === 'death') {
        f.die();
      } else if (mode === 'reuse') {
        f.setProcess(procStat(1234, '988'));
      } else if (mode === 'zombie') {
        f.setProcess(procStat(1234, '987', 'Z'));
      } else {
        f.setBoot('22222222-2222-4222-8222-222222222222');
      }

      gate.release();
      await rejected;
    });
  }
});

test('BR17-F: active epoch и удалённая launcher identity проверяются после await', async (t) => {
  for (const mode of ['epoch', 'missing-live'] as const) {
    await t.test(mode, async (sub) => {
      const f = await fixture(sub);
      const gate = barrier();

      f.defer(gate);

      const rejected = assert.rejects(factoryBrowserOwner(f.port, f.proof), /browser_run_stale/u);

      await gate.entered;

      if (mode === 'epoch') {
        const text = await readFile(f.active, 'utf8');

        await writeFile(f.active, text.replace('EPOCH=2', 'EPOCH=3'));
      } else {
        await unlink(f.live);
      }

      gate.release();
      await rejected;
    });
  }
});

test('BR17-G: подмена binding, неизвестное поле и небезопасный mode запрещены', async (t) => {
  const f = await fixture(t);
  const binding = await readBrowserBinding(f.root, f.proof);

  assert.throws(() => decodeBrowserBinding({ ...binding, extra: true }), /browser_run_stale/u);
  assert.throws(() => decodeBrowserBinding({ ...binding, sequence: -1 }), /browser_run_stale/u);
  await chmod(f.live, 0o644);
  await assert.rejects(() => factoryBrowserOwner(f.port, f.proof), /browser_run_stale/u);
});

test('BR17-H: revoke binding идемпотентен и оставляет прежний status active без изменения', async (t) => {
  const f = await fixture(t);
  const before = await readFile(f.active, 'utf8');

  await removeBrowserBinding(f.root, f.proof);
  await removeBrowserBinding(f.root, f.proof);
  assert.equal(await readFile(f.active, 'utf8'), before);
  await assert.rejects(() => factoryBrowserOwner(f.port, f.proof), /browser_run_stale/u);
});

test('Этап управляет серверной вкладкой через сокет только до смены попытки',
  { skip: !real || process.platform === 'win32', timeout: 30000 }, async (t) => {
    const f = await fixture(t);
    const { root, service, request, invoke } = await serverBrowserFixture(t, true, f.port);
    const url = await serverBrowserSite(t);
    const file = browserRelaySocket(root);
    const run = (input: unknown) => requestBrowserSocket(file, {
      schema: 1,
      proof: f.proof,
      input,
    }) as Promise<Record<string, unknown>>;
    let current = ATTEMPT;

    service.owners.register('task', {
      list: async () => [],
      owner: async (key) => key === f.proof.task ? JSON.stringify(['task', 'fixture', key, current]) : null,
    });

    const probe = await run({ action: 'probe' });

    assert.equal(probe.mode, 'grigdesk');
    assert.equal(probe.available, true);

    const opened = await run({ action: 'open', url });
    const input = { action: 'snapshot', tabId: opened.tabId };

    assert.match(String((await run(input)).text), /Проверка/u);
    assert.deepEqual((await invoke({ action: 'list' })).tabs, []);
    await assert.rejects(invoke(input), /browser_access_denied/u);

    const panel = (await request('server')).json();

    assert.equal(panel.tabs[0].kind, 'task');
    assert.equal(panel.tabs[0].key, f.proof.task);
    assert.equal(JSON.stringify(panel).includes(ATTEMPT), false);

    const shot = await run({ action: 'screenshot', tabId: opened.tabId });

    assert.equal(typeof shot.imagePath, 'string');
    assert.ok(String(shot.imagePath).startsWith(root + path.sep));

    current = NEXT_ATTEMPT;
    f.setTrusted({ attempt: current });
    await assert.rejects(run(input), /browser_run_stale/u);
    assert.deepEqual((await request('server')).json().tabs, []);
  });
