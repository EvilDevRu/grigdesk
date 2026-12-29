import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { TestContext } from 'node:test';

import { fixture } from '../../server/helpers/ctlBuildFixture.js';
import { menuTitle, down } from './menuFixture.mts';
import { startPty } from './pty.mts';

/**
 * Та же build-фикстура получает настоящий CLI вместо справочного стаба.
 * Все сборщики, установщики и системные команды остаются отдельными безопасными заглушками.
 */
export async function terminalBuildFixture(t: TestContext) {
  const box = await fixture(t, { binary: false });

  const cgroup = path.join(box.env.HOME, 'cgroup');
  const calls = path.join(box.env.HOME, 'menu-calls');
  const stubs = box.env.PATH.split(':')[0];

  assert.ok(stubs, 'В PATH фикстуры нет каталога заглушек');
  await writeFile(cgroup, '0::/user.slice/test.scope');

  const env = Object.assign(box.env, {
    GRIGDESK_CLI_CGROUP_FILE: cgroup,
    LC_ALL: '',
    LC_MESSAGES: '',
    LANG: 'ru_RU.UTF-8',
    TERM: 'xterm',
    DISPLAY: ':99',
    STUB_HOME: box.env.HOME,
  });

  for (const name of ['systemctl', 'journalctl', 'docker', 'xdg-open', 'notify-send']) {
    await writeFile(path.join(stubs, name), [
      '#!/bin/bash',
      `printf '${name} %s\\n' "$*" >> '${calls}'`,
      name === 'systemctl' ? 'echo "LoadState=not-found"' : 'true',
    ].join('\n'), { mode: 0o755 });
  }

  const descriptor = path.join(box.env.XDG_DATA_HOME, 'grigdesk/desktop/runtime.json');

  await mkdir(path.dirname(descriptor), { recursive: true });
  await writeFile(descriptor, JSON.stringify({
    version: 1,
    root: box.root,
    node: process.execPath,
  }));

  const insert = [
    'process.stdout.write("fixture-out " + args.join(" ") + "\\n");',
    'process.stderr.write("fixture-err\\n");',
    'if (args.includes("build:binary")) process.stdout.write("inner-elf-line\\n");',
    'if (failure.command === command && args.includes(failure.argument)) {',
    '  for (let index = 1; index <= 25; index++) process.stderr.write(`tail-${index}\\n`);',
    '}',
    'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 180);',
  ].join('\n');

  for (const file of [path.join(stubs, 'npm'), path.join(box.root, 'tools/mobile')]) {
    const original = await readFile(file, 'utf8');

    await writeFile(file, original.replace('process.exit(', insert + '\nprocess.exit('), { mode: 0o755 });
  }

  return {
    ...box,
    env,
    argv: (args: string[]) => [box.ctl, ...args],
  };
}

/**
 * Сборка выбирается настоящими клавишами меню или явным argv под тем же PTY.
 * В неполном TTY и cgroup проверяется прежнее делегирование, без нового журнала.
 */
export function launchBuild(t: TestContext, box: Awaited<ReturnType<typeof terminalBuildFixture>>,
  target: string, menu = false, options: Partial<Parameters<typeof startPty>[1]> = {}) {
  return startPty(t, {
    argv: box.argv(menu ? [] : ['build', target]),
    env: box.env,
    ...options,
  });
}

/**
 * Порядок пунктов совпадает с меню: all/server/qt/apk.
 * Ожидание подменю не зависит от скорости запуска Node или системных команд.
 */
export async function chooseBuild(session: ReturnType<typeof startPty>, target: string) {
  await session.wait(menuTitle);

  const before = session.output().length;

  const buildIndex = process.platform === 'linux' ? 5 : 4;

  session.write(down.repeat(buildIndex) + '\r');
  await session.wait(/Android APK/iu, 4000, before);

  const targets = ['all', 'server', ...process.platform === 'linux' ? ['qt'] : [], 'apk'];

  session.write(down.repeat(targets.indexOf(target)) + '\r');
}

/**
 * Сначала проверяет физический журнал в тестовой D, а затем читает его байты.
 * Постоянное имя обязано вести на последний собственный журнал после выхода CLI.
 */
export async function buildLog(box: Awaited<ReturnType<typeof terminalBuildFixture>>) {
  const directory = path.join(box.env.GRIGDESK_HOME, 'artifacts/ctl-build');
  const files = await readdir(directory).catch((error: NodeJS.ErrnoException): string[] => {
    assert.equal(error.code, 'ENOENT');

    return [];
  });

  assert.ok(files.includes('latest.log'), 'Полный журнал latest.log не создан в тестовой D');

  return {
    directory,
    files,
    text: await readFile(path.join(directory, 'latest.log'), 'utf8'),
  };
}
