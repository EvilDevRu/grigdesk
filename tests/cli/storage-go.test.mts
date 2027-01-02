import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { link, readFile, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test, { type TestContext } from 'node:test';

import { ChatArtifactRuns } from '../../server/src/lib/chat/artifactRuns.ts';
import { acquireDirectoryLock } from '../../shared/node/directoryLock.ts';
import type { StorageRow } from '../../shared/runtime/storageCleanup.ts';
import { DAY, oldTree } from '../helpers/deepseekRetentionFixture.mts';
import { down, menuTitle, up } from './helpers/menuFixture.mts';
import { assertRestored, startPty } from './helpers/pty.mts';
import { enterCleanup, step, storageFixture } from './helpers/storageFixture.mts';

const linux = { skip: process.platform !== 'linux' };
const newRun = () => 'run-' + randomUUID();

test('CTL-GO-04: по умолчанию только расчёт, при применении защищены живая блокировка и ссылка',
  linux, async (t) => {
    const { box, artifacts, invoke, calls, sessions } = await storageFixture(t);
    const protectedPath = await oldTree(artifacts, 'locked', 87);
    const deletable = await oldTree(artifacts, 'expired', 248);
    const neighbor = await oldTree(artifacts, 'neighbor', 512);
    const external = await oldTree(box.home, 'external', 31);
    const lock = await acquireDirectoryLock(protectedPath + '.lock');

    t.after(() => lock.release());
    await symlink(external, path.join(artifacts, 'linked'));

    const preview = await invoke('--json');

    assert.equal(preview.code, 0, preview.stderr);
    assert.equal(preview.stderr, '');
    assert.doesNotMatch(preview.stdout, /grigdesk_sid|sample-window-key|sandbox-cli-token/u);

    const full = JSON.parse(preview.stdout);

    assert.equal(full.format, 2);
    assert.equal(full.dryRun, true);
    assert.equal(full.olderThanMs, 7 * DAY);
    assert.equal(full.keepGenerations, 3);
    assert.equal(full.entries.find((item: StorageRow) => item.path === 'locked')?.reason, 'locked');
    assert.equal(full.selected, 2);
    assert.ok(!calls.some((url) => url.endsWith('/cleanups')));
    await stat(deletable);

    const flags = ['--json', '--artifact', 'expired', '--older-than', '7d', '--keep-generations', '3'];
    const review = await invoke(...flags, '--dry-run');
    const plan = JSON.parse(review.stdout);

    assert.equal(plan.entries.length, 1);
    assert.equal(plan.selected, 1);
    assert.ok(plan.wouldDeleteBytes > 0);
    assert.match(plan.confirmation, /^[a-f0-9]{64}$/u);

    const rejected = await invoke(...flags, '--apply', full.confirmation);

    assert.equal(rejected.code, 1);
    assert.match(rejected.stderr, /Код не соответствует/u);
    await stat(deletable);

    const applied = await invoke(...flags, '--apply', plan.confirmation);

    assert.equal(applied.code, 0, applied.stderr);

    const report = JSON.parse(applied.stdout);

    assert.equal(report.dryRun, false);
    assert.equal(report.freedBytes, plan.wouldDeleteBytes);
    assert.equal(report.entries[0].status, 'deleted');
    assert.equal(report.confirmation, undefined);
    assert.equal(sessions.size, 4);
    assert.equal(calls.filter((url) => url.endsWith('/cleanups')).length, 1);
    await stat(protectedPath);
    await stat(neighbor);
    await stat(external);
    await assert.rejects(() => stat(deletable), { code: 'ENOENT' });
  });

test('CTL-GO: явный выбор с двух страниц не расширяется и требует того же срока',
  linux, async (t) => {
    const { artifacts, calls, invoke } = await storageFixture(t);
    const names = Array.from({ length: 103 }, (_, index) => 'build-' + String(index).padStart(3, '0'));

    await Promise.all(names.map((name) => oldTree(artifacts, name)));

    const flags = ['--json', '--artifact', 'build-102', '--artifact', 'build-000'];
    const review = await invoke(...flags);

    assert.equal(review.code, 0, review.stderr);
    assert.ok(calls.some((url) => url.endsWith('?offset=100')));

    const result = JSON.parse(review.stdout);

    assert.deepEqual(result.entries.map((row: StorageRow) => row.path).sort(),
      ['build-000', 'build-102']);
    assert.equal(result.selected, 2);

    const refused = await invoke(...flags, '--older-than', '6d', '--apply', result.confirmation);

    assert.equal(refused.code, 1);
    assert.ok(!calls.some((url) => url.endsWith('/cleanups')));

    const applied = await invoke(...flags, '--apply', result.confirmation);

    assert.equal(applied.code, 0, applied.stderr);
    assert.equal(JSON.parse(applied.stdout).freedBytes, result.wouldDeleteBytes);
    await Promise.all(names.slice(1, -1).map((name) => stat(path.join(artifacts, name))));
    await assert.rejects(stat(path.join(artifacts, 'build-000')), { code: 'ENOENT' });
    await assert.rejects(stat(path.join(artifacts, 'build-102')), { code: 'ENOENT' });
  });

test('CTL-GO: удаление не работает без сервера и при несовпадении каталога', linux, async (t) => {
  const { box, artifacts, env, calls } = await storageFixture(t);
  const preserved = await oldTree(artifacts, 'preserved');
  const offline = { GRIGDESK_WINDOW_KEY_PATH: path.join(box.home, 'missing'), LC_ALL: 'en' };
  const denied = await box.run(['artifacts-cleanup', '--json'], offline);

  assert.equal(denied.code, 1);
  assert.match(denied.stderr, /--inventory/u);
  assert.equal(denied.stdout, '');

  const inventory = await box.run(['artifacts-cleanup', '--inventory', '--json'], offline);

  assert.equal(inventory.code, 0);
  assert.equal(JSON.parse(inventory.stdout).entries[0].path, 'preserved');
  assert.equal(calls.length, 0);

  const result = await box.run(['artifacts-cleanup', '--json'], {
    ...env, GRIGDESK_ARTIFACTS_DIR: box.home,
  });

  assert.equal(result.code, 1);
  assert.match(result.stderr, /GRIGDESK_ARTIFACTS_DIR/u);
  assert.ok(!calls.some((url) => url.endsWith('/previews')));
  await stat(preserved);
});

test('CTL-GO: чат сохраняет результаты, старые запуски и общий кэш при удалении временных файлов',
  linux, async (t) => {
    const { runs, invoke, calls } = await storageFixture(t);
    const id = newRun();
    const env = { environment: 'example' };
    const a = await runs.begin('first', id, 'alpha', env);
    const b = await runs.begin('first', newRun(), null, env);
    const legacy = await runs.begin('legacy', newRun(), 'alpha');
    const cache = path.join(a.cache, 'data');
    const temp = path.join(a.directory, 'tmp', 'intermediate');
    const other = path.join(b.directory, 'tmp', 'intermediate');
    const final = path.join(a.directory, 'results', 'result');
    const old = path.join(legacy.directory, 'result');

    runs.chatCatalog = async () => [{ id: 'first', title: 'Пробный чат' }];
    await writeFile(cache, 'кэш');
    await writeFile(temp, Buffer.alloc(8192, 1));
    await link(temp, other);
    await writeFile(final, 'отчёт');
    await writeFile(old, 'сохранить');
    await a.finish(Date.now() - 3 * DAY);
    await b.finish();
    await legacy.finish();

    const active = await runs.begin('active', newRun(), 'alpha', env);
    const preview = await invoke('--chat-runs', '--temporary', '--json').finally(() => active.finish());

    assert.equal(preview.code, 0, preview.stderr);

    const full = JSON.parse(preview.stdout);

    assert.equal(full.selected, 2);
    assert.ok(full.wouldDeleteBytes >= 8192);
    assert.ok(full.entries.some((item: StorageRow) => item.reason === 'active'));
    assert.ok(full.entries.some((item: StorageRow) => item.run?.title === 'Пробный чат'));
    assert.equal(full.entries.find((item: StorageRow) => item.path.endsWith(id))?.run?.projectId, 'alpha');

    const flags = ['--chat-runs', '--temporary', '--project', 'alpha', '--older-than', '24h',
      '--run', id, '--json'];
    const review = await invoke(...flags);
    const plan = JSON.parse(review.stdout);

    assert.equal(plan.selected, 1);
    assert.equal(plan.entries.length, 1);
    assert.deepEqual(plan.entries[0].run.actions, ['temporary']);
    assert.equal(plan.entries[0].run.parts.results.files, 0);
    assert.ok(plan.wouldDeleteBytes < full.wouldDeleteBytes);
    await writeFile(path.join(a.directory, 'tmp', 'added'), 'новый файл');

    const changed = await invoke(...flags, '--apply', plan.confirmation);

    assert.equal(changed.code, 1);
    assert.ok(!calls.some((url) => url.endsWith('/cleanups')));
    await stat(temp);

    const reviewed = JSON.parse((await invoke(...flags)).stdout);
    const confirmed = await invoke(...flags, '--apply', reviewed.confirmation);

    assert.equal(confirmed.code, 0, confirmed.stderr);
    assert.equal(JSON.parse(confirmed.stdout).freedBytes, reviewed.wouldDeleteBytes);
    await assert.rejects(() => stat(temp), { code: 'ENOENT' });
    await stat(other);
    await stat(cache);
    assert.equal(await readFile(final, 'utf8'), 'отчёт');
    assert.equal(await readFile(old, 'utf8'), 'сохранить');

    const missing = await invoke('--chat-runs', '--run', id, '--run', newRun());
    const wrongScope = await invoke('--chat-runs', '--no-project', '--run', id);

    assert.equal(missing.code, 1);
    assert.equal(wrongScope.code, 1);

    const cacheArgs = ['--chat-runs', '--project', 'alpha', '--cache', '--run', path.basename(a.cache)];
    const candidate = JSON.parse((await invoke(...cacheArgs, '--json')).stdout);

    assert.equal(candidate.entries[0].run.sharedCache, true);
    assert.deepEqual(candidate.entries[0].run.actions, ['cache']);

    const cleared = await invoke(...cacheArgs, '--apply', candidate.confirmation);

    assert.equal(cleared.code, 0, cleared.stderr);
    await assert.rejects(() => stat(cache), { code: 'ENOENT' });
    await stat(final);
    await stat(other);
  });

test('CTL-GO: закрепление и открепление старой папки требуют разных подтверждений', linux, async (t) => {
  const { runs, invoke } = await storageFixture(t);
  const old = await runs.begin('legacy', newRun(), null);
  const keep = path.join(old.directory, '.keep');
  const args = ['--chat-runs', '--no-project', '--run', path.basename(old.directory), '--json'];

  await old.finish();

  const pin = JSON.parse((await invoke(...args, '--pin')).stdout);

  assert.equal(pin.wouldDeleteBytes, 0);
  assert.equal((await invoke(...args, '--pin', '--apply', pin.confirmation)).code, 0);
  assert.equal((await stat(keep)).size, 0);
  assert.equal((await invoke(...args)).code, 1);

  const unpin = JSON.parse((await invoke(...args, '--unpin')).stdout);

  assert.notEqual(pin.confirmation, unpin.confirmation);
  assert.equal((await invoke(...args, '--unpin', '--apply', pin.confirmation)).code, 1);
  await stat(keep);
  assert.equal((await invoke(...args, '--unpin', '--apply', unpin.confirmation)).code, 0);
  await assert.rejects(() => stat(keep), { code: 'ENOENT' });
  await stat(old.directory);
});

test('CTL-GO-06: подтверждение уборки листает отчёт, по умолчанию отменяет и освобождает снимок',
  linux, async (t) => {
    const { box, env, artifacts, calls } = await storageFixture(t);
    const names = Array.from({ length: 20 }, (_, index) => 'archive-' + String(index).padStart(2, '0'));

    await Promise.all(names.map((name) => oldTree(artifacts, name, 64)));

    const session = startPty(t, {
      argv: box.argv(),
      env: {
        ...box.environment,
        ...env,
        TERM: 'xterm-256color',
      },
      columns: 82,
      rows: 17,
    });

    await session.wait(menuTitle);
    await step(session, enterCleanup, /Старые сборки/u);
    await step(session, down + '\r', /Проверить выбор \(0\)/u);
    await step(session, up.repeat(3) + '\r', /Проверить выбор \(20\)/u);
    await step(session, '\r', /PgUp\/PgDn/u);
    await step(session, '\x1b[F', /archive-19/u);
    await session.wait(/› Отмена/u);
    await step(session, '\r', /Проверить выбор \(20\)/u);
    await step(session, '\x1b', /Старые сборки/u);
    await step(session, '\x1b', menuTitle);
    session.write('\x1b');

    const result = await session.done;

    await stat(path.join(artifacts, 'archive-19'));
    assert.equal(result.code, 0);
    assert.ok(!calls.some((url) => url.endsWith('/cleanups')));
    assert.ok(calls.some((url) => url.endsWith('/release')));
    assertRestored(result, session.output());
  });

test('CTL-GO: мастер выбирает проект, чат и отдельный запуск, удаляя только временную папку',
  linux, async (t) => {
    const { box, env, runs, calls } = await storageFixture(t);
    const first = await runs.begin('work', newRun(), 'alpha', { environment: 'one' });
    const second = await runs.begin('work', newRun(), 'alpha', { environment: 'two' });
    const file = path.join(first.directory, 'tmp', 'large');
    const keep = path.join(second.directory, 'tmp', 'small');

    runs.chatCatalog = async () => [{ id: 'work', title: 'Release notes' }];
    await writeFile(file, Buffer.alloc(65536, 1));
    await writeFile(keep, 'small');
    await first.finish();
    await second.finish();

    const session = startPty(t, {
      argv: box.argv(),
      env: {
        ...box.environment,
        ...env,
        TERM: 'xterm-256color',
        LC_ALL: 'en_US.UTF-8',
      },
      columns: 76,
      rows: 21,
    });

    await session.wait(menuTitle);
    await step(session, enterCleanup, /Chat runs/u);
    await step(session, '\r', /Пробный проект/u);
    await step(session, down.repeat(2) + '\r', /Delete temporary files/u);
    await step(session, '\r', /Release notes/u);
    await step(session, down + '\r', /Review selection \(0\)/u);
    await step(session, '\r', /Review selection \(1\)/u);
    await step(session, 'v', /› Cancel/u);
    await stat(file);
    await step(session, down + '\r', /Freed/u);
    await session.wait(/Enter or Esc/u);
    await step(session, '\r', menuTitle);
    session.write('\x1b');

    const result = await session.done;

    assert.equal(result.code, 0);
    assertRestored(result, session.output());
    assert.equal(calls.filter((url) => url.endsWith('/previews')).length, 1);
    assert.equal(calls.filter((url) => url.endsWith('/cleanups')).length, 1);
    await assert.rejects(() => stat(file), { code: 'ENOENT' });
    await stat(path.join(first.directory, 'results'));
    await stat(keep);
  });

/**
 * Предыдущий процесс успел записать только начало запуска. Новая служба
 * видит итог хода, пока тест не меняет его отпечаток между двумя расчётами.
 */
async function interruptedRun(t: TestContext) {
  const box = await storageFixture(t);
  const registry = path.join(path.dirname(box.artifacts), 'state', 'chat-artifact-runs');
  const previous = new ChatArtifactRuns(registry, box.artifacts);
  const id = newRun();
  const item = await previous.begin('past', id, 'alpha');
  const file = path.join(item.directory, 'work');
  const date = new Date(Date.now() - 3 * DAY);
  const outcome = { at: date.getTime(), stamp: 'original' };

  await writeFile(file, 'прерванный запуск');
  await utimes(file, date, date);
  await utimes(item.directory, date, date);
  box.runs.chatCatalog = async () => [{ id: 'past', title: 'Пробный ход' }];
  box.runs.runOutcome = async (chat, run) => chat === 'past' && run === id ? outcome : null;

  return {
    ...box,
    file,
    id,
    outcome,
  };
}

test('CTL-GO: прерванные запуски требуют своего кода и неизменного итога', linux, async (t) => {
  const { runs, invoke, file, id, outcome, calls } = await interruptedRun(t);
  const completed = await runs.begin('past', newRun(), 'alpha');
  const flags = ['--chat-runs', '--interrupted', '--project', 'alpha', '--older-than', '1d', '--json'];

  await completed.finish(outcome.at);

  const preview = await invoke(...flags, '--dry-run');

  assert.equal(preview.code, 0, preview.stderr);

  const plan = JSON.parse(preview.stdout);

  assert.equal(plan.interrupted, true);
  assert.equal(plan.olderThanMs, DAY);
  assert.equal(plan.selected, 1);
  assert.equal(plan.entries.length, 1);
  assert.ok(plan.entries[0].path.endsWith(id));
  assert.equal(plan.entries[0].run.outcomeAt, outcome.at);
  assert.equal(plan.entries[0].run.finishedAt, null);
  assert.deepEqual(plan.entries[0].run.actions, ['remove']);
  assert.doesNotMatch(preview.stdout, /original/u);

  outcome.stamp = 'different';

  const refused = await invoke(...flags, '--apply', plan.confirmation);

  assert.equal(refused.code, 1);
  assert.ok(!calls.some((url) => url.endsWith('/cleanups')));
  await stat(file);

  const revised = await invoke(...flags);
  const approved = await invoke(...flags, '--apply', JSON.parse(revised.stdout).confirmation);

  assert.equal(approved.code, 0, approved.stderr);
  assert.equal(JSON.parse(approved.stdout).interrupted, true);
  await assert.rejects(() => stat(file), { code: 'ENOENT' });
  await stat(completed.directory);
});

test('CTL-GO: мастер показывает итог прерванного запуска и ждёт отдельного согласия', linux, async (t) => {
  const { box, file, env, calls } = await interruptedRun(t);
  const session = startPty(t, {
    argv: box.argv(),
    env: {
      ...box.environment,
      ...env,
      TERM: 'xterm-256color',
    },
    columns: 112,
    rows: 25,
  });

  await session.wait(menuTitle);
  await step(session, enterCleanup, /Прерванные запуски чатов/u);
  await step(session, down.repeat(3) + '\r', /Пробный проект/u);
  await step(session, '\r', /Пробный ход/u);
  await step(session, '\r', /Итог хода/u);
  await step(session, '\r', /Проверить выбор \(1\)/u);
  await step(session, 'v', /› Отмена/u);
  await stat(file);
  assert.ok(!calls.some((url) => url.endsWith('/cleanups')));
  await step(session, down + '\r', /Освобождено/u);
  await session.wait(/Enter или Esc/u);
  await step(session, '\r', menuTitle);
  session.write('\x1b');

  const result = await session.done;

  assert.equal(result.code, 0);
  assertRestored(result, session.output());
  await assert.rejects(() => stat(file), { code: 'ENOENT' });
});
