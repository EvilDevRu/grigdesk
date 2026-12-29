import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';

import { assertRestored } from './helpers/pty.mts';
import { visibleLines, exitMenus } from './helpers/menuFixture.mts';
import { expectedBuildCalls } from '../server/helpers/ctlBuildFixture.js';
import {
  terminalBuildFixture, launchBuild, chooseBuild, buildLog,
} from './helpers/buildFixture.mts';

const completedBuild = /Сборка завершена|Сборка выполнена|Build (?:complete|finished|succeeded)/iu;

/**
 * Команда заканчивает сборку внутри меню, после чего Esc возвращает человека к выбору.
 * Окно запускается отдельной командой, повторный вход в интерфейс не требуется.
 */
async function leaveSuccessfulMenu(session: ReturnType<typeof launchBuild>) {
  await session.wait(completedBuild, 10000);

  const result = await exitMenus(session);

  assert.equal(result.code, 0, session.output());
  assertRestored(result, session.output());
}

for (const target of ['all', 'server', ...process.platform === 'linux' ? ['qt'] : [], 'apk']) {
  for (const locale of ['ru_RU.UTF-8', 'en_US.UTF-8']) {
    test(`BS-RESULTS: меню ${target}, ${locale}, журнал, итог и сохранение длительностей`, async (t) => {
      const box = await terminalBuildFixture(t);
      const session = launchBuild(t, box, target, true, {
        env: { ...box.env, LC_ALL: locale },
      });

      await chooseBuild(session, target);
      await leaveSuccessfulMenu(session);

      const log = await buildLog(box);
      const history = path.join(box.env.GRIGDESK_HOME, 'state/ctl-build-timings.json');
      const stages = JSON.parse(await readFile(history, 'utf8')).variants[target];

      assert.ok(stages.length > 0);
      assert.ok(stages.every((stage: { durationMs: number }) => stage.durationMs > 0));
      assert.doesNotMatch(session.output(), /fixture-out|fixture-err/u);

      if (target === 'qt') {
        assert.deepEqual(stages.map((stage: { id: string }) => stage.id), ['qt.configure', 'qt.build']);
      } else {
        assert.match(log.text, /fixture-out/u);
        assert.match(log.text, /fixture-err/u);
      }

      if (target === 'all' || target === 'server') {
        assert.match(log.text, /inner-elf-line/u);
        assert.match(session.output(), /desktop use-server/u);
      }
    });
  }
}

for (const [target, command, argument, code] of [
  ['server', 'npm', 'build:binary', 21],
  ['server', 'npm', 'install:binary', 22],
  ['server', 'npm', 'install', 23],
  ['apk', 'mobile', 'build', 26],
] as const) {
  test(`BS-RESULTS: отказ ${argument} сохраняет код и хвост журнала`, async (t) => {
    const box = await terminalBuildFixture(t);

    await box.fail(command, argument, code);

    const session = launchBuild(t, box, target);
    const result = await session.done;

    assert.equal(result.code, code, session.output());
    assert.match(session.output(), /tail-25/u);
    assert.doesNotMatch(session.output(), /tail-1\r?\n/u);
    assert.match((await buildLog(box)).text, /tail-1\n/u);
    assertRestored(result, session.output());
  });
}

for (const mode of ['agent', 'stdin-pipe', 'stdout-pipe']) {
  test(`BS-DIRECT барьер: ${mode}, прежний поток и отсутствие рекурсии/новых журналов`, async (t) => {
    const box = await terminalBuildFixture(t);

    if (mode === 'agent') {
      await writeFile(box.env.GRIGDESK_CLI_CGROUP_FILE, '0::/user.slice/grigdesk-server.service');
    }

    const session = launchBuild(t, box, 'server', false, {
      inputTTY: mode !== 'stdin-pipe',
      outputTTY: mode !== 'stdout-pipe',
    });
    const result = await session.done;
    const { stat } = await import('node:fs/promises');

    assert.equal(result.code, 0, session.output());
    assert.equal(result.timedOut, false);
    assert.match(session.output(), /fixture-out/u);
    assert.doesNotMatch(session.output(), /Журнал|\d+%/u);
    assert.deepEqual(await box.calls(), expectedBuildCalls(box, 'server'));
    await assert.rejects(stat(path.join(box.env.GRIGDESK_HOME, 'artifacts/ctl-build')), { code: 'ENOENT' });
  });
}

test('BS-STDIN: дочерний read получает EOF, сборка не останавливается по SIGTTIN', async (t) => {
  const box = await terminalBuildFixture(t);
  const stubs = box.env.PATH.split(':')[0];

  assert.ok(stubs, 'В PATH фикстуры нет каталога заглушек');

  const npm = path.join(stubs, 'npm');
  const pidFile = path.join(box.env.HOME, 'reader-pid');

  await rename(npm, `${npm}.real`);
  await writeFile(npm, [
    '#!/bin/bash',
    `echo $$ > '${pidFile}'`,
    'read -r -t 3 line',
    'printf "stdin-read=%s\\n" "$?"',
    'exec "${BASH_SOURCE[0]}.real" "$@"',
  ].join('\n'), { mode: 0o755 });

  const session = launchBuild(t, box, 'server', true);

  await chooseBuild(session, 'server');
  await session.wait(completedBuild, 8000);

  const log = await buildLog(box);
  const codes = [...log.text.matchAll(/stdin-read=(\d+)/gu)].map((match) => Number(match[1]));

  assert.ok(codes.length >= 1);
  assert.ok(codes.every((code) => code > 0 && code < 128), 'read должен получить EOF, не timeout');

  const pid = (await readFile(pidFile, 'utf8')).trim();
  const stat = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => '');

  assert.doesNotMatch(stat, /\) T /u);
  await leaveSuccessfulMenu(session);
});

test('BS-RESULTS: узкий терминал, resize, NO_COLOR и TERM=dumb без потери полного журнала', async (t) => {
  const box = await terminalBuildFixture(t);
  const stubs = box.env.PATH.split(':')[0];

  assert.ok(stubs, 'В PATH фикстуры нет каталога заглушек');

  const npm = path.join(stubs, 'npm');
  const ready = path.join(box.env.HOME, 'dumb-step-ready');
  const release = path.join(box.env.HOME, 'dumb-step-release');

  // Шаг удерживается без нового вывода и событий, поэтому лишние блоки вызваны таймером.
  // Барьер снимается перед проверками, чтобы ошибка не оставляла сборку ожидающей файл.
  await rename(npm, `${npm}.real`);
  await writeFile(npm, [
    '#!/bin/bash',
    'echo ready > "$STUB_HOME/dumb-step-ready"',
    'while [[ ! -f "$STUB_HOME/dumb-step-release" ]]; do sleep 0.02; done',
    'exec "${BASH_SOURCE[0]}.real" "$@"',
  ].join('\n'), { mode: 0o755 });

  const session = launchBuild(t, box, 'server', true, {
    columns: 40,
    env: {
      ...box.env,
      NO_COLOR: '1',
      TERM: 'dumb',
    },
  });

  await chooseBuild(session, 'server');

  let repeatedBlocks = 0;

  try {
    const deadline = Date.now() + 4000;

    while (!existsSync(ready) && !session.finished() && Date.now() < deadline) {
      await pause(25);
    }

    assert.ok(existsSync(ready), 'Сборочный шаг не достиг файлового барьера');

    const before = session.output().length;

    await pause(800);
    repeatedBlocks = visibleLines(session.output().slice(before))
      .filter((line) => line.startsWith('◇ ')).length;
  } finally {
    await writeFile(release, '');
  }

  await session.wait(completedBuild, 10000);
  assert.doesNotMatch(session.output(), /\x1b\[[\d;]*m/u);

  const log = await buildLog(box);

  assert.match(log.text, /fixture-out/u);
  assert.match(log.text, /fixture-err/u);
  await leaveSuccessfulMenu(session);
  t.diagnostic(`Блоков прогресса за 800 мс без событий: ${repeatedBlocks}`);
  assert.ok(repeatedBlocks <= 2,
    `TERM=dumb допечатал ${repeatedBlocks} блоков за 800 мс без событий шага`);
});

test('BS-CANCEL: прерывание сборки в меню завершает её группу и сохраняет чужой процесс', async (t) => {
  const box = await terminalBuildFixture(t);
  const npm = path.join(box.env.PATH.split(':')[0]!, 'npm');
  const pidsFile = path.join(box.env.HOME, 'tree-pids');
  const sentinel = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });

  t.after(() => sentinel.kill('SIGKILL'));
  await writeFile(npm, [
    '#!/bin/bash',
    'sleep 20 &',
    `printf "%s %s" "$$" "$!" > '${pidsFile}'`,
    'wait',
  ].join('\n'), { mode: 0o755 });

  const session = launchBuild(t, box, 'server', true);

  await chooseBuild(session, 'server');

  for (let attempt = 0; attempt < 100 && !existsSync(pidsFile); attempt++) {
    await pause(40);
  }

  const pids = (await readFile(pidsFile, 'utf8')).split(' ').map(Number);

  assert.equal(pids.length, 2);
  assert.ok(pids.every((pid) => Number.isSafeInteger(pid) && pid > 1));
  session.write('\x03');
  await session.wait(/Действие прервано/u);
  await exitMenus(session);
  assert.equal(sentinel.exitCode, null);
  assert.equal(sentinel.signalCode, null);

  for (const pid of pids) {
    const stat = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => '');

    assert.ok(!stat || /\) Z /u.test(stat), `Свой процесс ${pid} остался жив: ${stat}`);
  }

  await assert.rejects(readFile(path.join(box.env.GRIGDESK_HOME, 'state/ctl-build-timings.json')),
    { code: 'ENOENT' });
});

test('BS-SUMMARY: свой descriptor v4 не порождает подсказку выбора сервера', async (t) => {
  const box = await terminalBuildFixture(t);
  const file = path.join(box.env.XDG_DATA_HOME, 'grigdesk/desktop/runtime.json');
  const descriptor = JSON.stringify({
    version: 4,
    kind: 'binary',
    binary: path.join(box.root, 'bin/grigdesk-server'),
    home: box.env.GRIGDESK_HOME,
    cliPaths: [],
  });

  await writeFile(file, descriptor);

  const session = launchBuild(t, box, 'server');

  const result = await session.done;

  assert.equal(result.code, 0, session.output());
  assert.match(session.output(), completedBuild);
  assert.doesNotMatch(session.output(), /grigdesk-ctl desktop use-server/u);
  assert.equal(await readFile(file, 'utf8'), descriptor);
});
