import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, rename, stat, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { completed, createSandbox } from './helpers/sandbox.mts';
import { buildLog, chooseBuild, launchBuild, terminalBuildFixture } from './helpers/buildFixture.mts';
import { down, menuTitle, up, visibleLines } from './helpers/menuFixture.mts';
import { assertRestored, startPty } from './helpers/pty.mts';
import { acquireDirectoryLock } from '../../shared/node/directoryLock.ts';
import { DAY, oldTree, retentionFixture } from '../helpers/deepseekRetentionFixture.mts';

const qtMenuOffset = Number(process.platform === 'linux');

test('CTL-GO-01: состояние берётся из указанного физического checkout', async (t) => {
  const fixture = await createSandbox(t, { go: true });
  const other = await createSandbox(t, { go: true });

  fixture.unit({
    LoadState: 'loaded',
    ActiveState: 'active',
    SubState: 'running',
    Result: 'success',
    WorkingDirectory: path.join(fixture.root, 'server'),
  });
  other.unit({
    LoadState: 'loaded',
    ActiveState: 'active',
    SubState: 'running',
    Result: 'success',
    WorkingDirectory: path.join(fixture.root, 'server'),
  });
  await fixture.serve('grigdesk');
  await other.serve('grigdesk');

  const own = await fixture.run(['status', '--json']);
  const foreign = await other.run(['status', '--json']);

  assert.equal(own.code, 0, own.stderr);
  assert.equal(foreign.code, 0, foreign.stderr);
  assert.equal(JSON.parse(own.stdout).server.state, 'ready');
  assert.equal(JSON.parse(own.stdout).server.managed, true);
  assert.equal(JSON.parse(foreign.stdout).server.state, 'mismatch');
  assert.match(JSON.parse(foreign.stdout).server.reason, /другую копию/u);
});

test('CTL-GO-RELAY: статус читает связи сервера без обращения к Docker', async (t) => {
  const fixture = await createSandbox(t, { go: true });

  await fixture.serve('grigdesk', {
    relays: [{ name: 'Дом', link: { state: 'online' } }],
  });

  const result = await fixture.run(['relay', 'status', '--json']);

  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { relay: { links: [{ name: 'Дом', state: 'online' }] } });

  for (const action of ['start', 'stop', 'restart', 'logs']) {
    const removed = await fixture.run(['relay', action]);

    assert.equal(removed.code, 2, removed.stderr);
  }

  assert.ok(fixture.calls().every((call) => !call.startsWith('docker ')));
});

test('CTL-GO-02: меню запускает web-сборку, сохраняет вывод и показывает результат', async (t) => {
  const fixture = await terminalBuildFixture(t, true);
  const session = launchBuild(t, fixture, 'web', true);

  await chooseBuild(session, 'web', true);
  await session.wait(/50%.*Веб: сборка/u);
  await session.wait(/Сборка завершена|Сборка выполнена/iu);

  const log = await buildLog(fixture);

  assert.match(session.output(), /Веб: зависимости/u);
  assert.match(session.output(), /50%.*Веб: сборка/u);
  assert.match(log.text, /fixture-out.*build/u);
  assert.match(log.text, /fixture-err/u);
  await returnFromBuild(session);
});

test('CTL-GO-BUILD-GROUPS: отдельные сборки видны, стрелки пропускают заголовки', async (t) => {
  const fixture = await terminalBuildFixture(t, true);
  const session = launchBuild(t, fixture, 'apk', true);

  await session.wait(menuTitle);

  const beforeBuild = session.output().length;

  session.write(down.repeat(5 + qtMenuOffset) + '\r');
  await session.wait(/Esc назад/u, 4000, beforeBuild);

  const rows = visibleLines(session.output().slice(beforeBuild))
    .map((line) => line.trim().replace(/\s+›$/u, ''));
  const buildRows = rows.slice(rows.lastIndexOf('Сборка') + 1);
  const expected = [
    'ПРИЛОЖЕНИЕ', 'Окно вместе с вебом', 'ОТДЕЛЬНЫЕ СБОРКИ', 'Android APK',
  ];

  if (qtMenuOffset) {
    expected.push('Qt-клиент');
  }

  assert.deepEqual(buildRows.filter((line) => expected.includes(line)), expected);
  assert.ok(!buildRows.includes('DeepSeek Harness'));
  session.write(down.repeat(4) + '\r');
  await session.wait(/Сборка завершена|Сборка выполнена/iu);

  const log = await buildLog(fixture);

  assert.match(log.text, /fixture-out build/u);
  session.write('\x03');

  const result = await session.done;

  assert.equal(result.code, 130);
  assertRestored(result, session.output());
});

test('CTL-GO-QT: отдельная сборка и открытие Qt через меню', {
  skip: process.platform !== 'linux',
}, async (t) => {
  const box = await createSandbox(t, { go: true });
  const output = path.join(box.root, 'bin/qt-client');
  const launch = path.join(box.home, 'qt-launch');
  const key = path.join(box.home, 'window-key');
  const environment = {
    LC_ALL: 'ru_RU.UTF-8',
    DISPLAY: ':99',
    GRIGDESK_WINDOW_KEY_PATH: key,
    CMAKE_BUILD_PARALLEL_LEVEL: '',
  };
  const cmake = path.join(box.home, 'stubs/cmake');

  await writeFile(cmake, [
    '#!/bin/bash',
    'printf "cmake %s\\n" "$*" >> "$STUB_HOME/calls.log"',
    'if [[ $1 == --build ]]; then',
    '  if [[ ${QT_TEST_FAIL:-} == 1 ]]; then exit 17; fi',
    '  cat > "$2/grigdesk-qt" <<\'APP\'',
    '#!/bin/bash',
    'printf "%s\\n" "$@" "$GRIGDESK_WINDOW_KEY_PATH" > "$STUB_HOME/qt-launch"',
    'APP',
    '  chmod +x "$2/grigdesk-qt"',
    'fi',
  ].join('\n'), { mode: 0o755 });

  const missing = await box.run(['open-qt'], environment);

  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /grigdesk-ctl build qt/u);
  assert.deepEqual(box.calls(), []);

  const built = await box.run(['build', 'qt'], environment);

  assert.equal(built.code, 0, built.stderr);
  assert.ok(built.stdout.includes(path.join(output, 'grigdesk-qt')));
  assert.deepEqual(box.calls(), [
    `cmake -S ${path.join(box.root, 'client')} -B ${output} -G Ninja` +
      ' -DCMAKE_BUILD_TYPE=Release -DBUILD_TESTING=OFF',
    `cmake --build ${output} --target grigdesk-qt --parallel 3`,
  ]);

  const noTools = { ...environment, PATH: path.join(box.home, 'empty-path') };
  const noCMake = await box.run(['build', 'qt'], noTools);

  assert.equal(noCMake.code, 1);
  assert.match(noCMake.stderr, /CMake не найден/u);

  const session = startPty(t, {
    argv: box.argv(),
    env: {
      ...box.environment,
      ...environment,
      TERM: 'xterm',
    },
  });

  await session.wait(menuTitle);
  session.write('\r');
  await session.wait(/Qt-клиент открывается/u);
  await box.waitFor(() => existsSync(launch) && readFileSync(launch, 'utf8').includes(key));
  assert.equal(await readFile(launch, 'utf8'), `--local\n${box.port}\n${key}\n`);
  assert.ok(!box.calls().some((call) => call.startsWith('app ') || call.includes('systemctl --user start')));
  session.write('\x03');
  assert.equal((await session.done).code, 130);

  const localTools = path.join(box.root, 'bin/qt-toolchain/bin');

  await mkdir(localTools, { recursive: true });
  await rename(cmake, path.join(localTools, 'cmake'));

  const failed = await box.run(['build', 'qt'], { ...noTools, QT_TEST_FAIL: '1' });
  const refused = await box.run(['open-qt'], environment);

  assert.equal(failed.code, 17);
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /grigdesk-ctl build qt/u);
});

for (const outcome of ['failed', 'cancelled'] as const) {
  test(`CTL-GO-07: исход сборки ${outcome} остаётся внутри меню`, async (t) => {
    const fixture = await terminalBuildFixture(t, true);

    if (outcome === 'failed') {
      await fixture.fail('npm', 'build', 17);
    }

    const session = launchBuild(t, fixture, 'web', true);

    await chooseBuild(session, 'web', true);

    if (outcome === 'cancelled') {
      await session.wait(/Веб: зависимости/u);
      session.write('\x03');
      await session.wait(/Действие прервано/u);
    } else {
      await session.wait(/Команда завершилась с кодом 17/u);
      await session.wait(/tail-25/u);
    }

    await returnFromBuild(session);
  });
}

/**
 * У карточки результата и двух уровней меню общий альтернативный экран.
 * Проверка закрывает весь сеанс только после подтверждения возврата к той же цели.
 */
async function returnFromBuild(session: ReturnType<typeof startPty>) {
  await session.wait(/Enter \/ Esc — назад/u);

  const beforeResult = session.output().length;

  assert.doesNotMatch(session.output(), /\x1b\[\?1049l/u);
  session.write('\r');
  await session.wait(/› Только веб/u, 4000, beforeResult);

  const beforeParent = session.output().length;

  session.write('\x1b');
  await session.wait(menuTitle, 4000, beforeParent);
  assert.doesNotMatch(session.output(), /\x1b\[\?1049l/u);
  session.write('\x1b');

  const result = await session.done;
  const output = session.output();

  assert.equal(result.code, 0);
  assert.equal(output.match(/\x1b\[\?1049h/gu)?.length, 1);
  assert.equal(output.match(/\x1b\[\?1049l/gu)?.length, 1);
  assertRestored(result, output);
}

for (const [index, target, label] of [
  [0, 'linux-x64', 'Linux x64'], [1, 'windows-x64', 'Windows x64'],
] as const) {
  test(`CTL-GO-08: ${label} запускает свою цель и возвращается в меню`, {
    skip: process.platform !== 'linux' || process.arch !== 'x64',
  }, async (t) => {
    const fixture = await terminalBuildFixture(t, true);
    const script = path.join(fixture.root, 'tools/distribution.mts');
    const expected = JSON.stringify(['build', '--target', target, '--channel', 'dev']);

    await writeFile(script, [
      'if (process.env.GRIGDESK_CTL_DIST_PROGRESS !== "1") process.exit(2);',
      `if (JSON.stringify(process.argv.slice(2)) !== ${JSON.stringify(expected)}) process.exit(2);`,
      'process.stderr.write("\\r25% Подготовка дистрибутива");',
      'await new Promise((resolve) => setTimeout(resolve, 300));',
      'process.stderr.write("\\r100% Готово\\n");',
      'process.stdout.write("Кандидат собран\\n");',
    ].join('\n'));

    const session = launchBuild(t, fixture, 'web', true);

    await session.wait(menuTitle);

    const root = session.output().length;

    session.write(down.repeat(8 + qtMenuOffset) + '\r');
    await session.wait(/› Linux x64/u, 4000, root);

    if (index > 0) {
      session.write(down);
      await session.wait(new RegExp('› ' + label, 'u'), 4000, root);
    }

    session.write('\r');
    await session.wait(/25% Подготовка дистрибутива/u);
    await session.wait(/Кандидат собран/u);
    await session.wait(/Enter \/ Esc — назад/u);

    const beforeResult = session.output().length;

    session.write('\x1b');
    await session.wait(new RegExp('› ' + label, 'u'), 4000, beforeResult);
    assert.doesNotMatch(session.output(), /\x1b\[\?1049l/u);
    session.write('\x03');

    const result = await session.done;

    assert.equal(result.code, 130);
    assertRestored(result, session.output());
  });
}

test('CTL-GO-DIST: заблокированные платформы сохраняют выбор, Android запускает сборку APK', {
  skip: process.platform !== 'linux' || process.arch !== 'x64',
}, async (t) => {
  const fixture = await terminalBuildFixture(t, true);
  const session = launchBuild(t, fixture, 'apk', true);

  await session.wait(menuTitle);
  session.write(down.repeat(8 + qtMenuOffset) + '\r');
  await session.wait(/› Linux x64/u);
  session.write(down.repeat(3));

  for (const label of ['macOS Apple Silicon', 'Linux ARM64', 'Windows ARM64']) {
    const selected = new RegExp('› ' + label + ' · недоступно', 'u');

    await session.wait(selected);

    const before = session.output().length;

    session.write('\r');
    await session.wait(selected, 4000, before);
    session.write(down);
  }

  const before = session.output().length;

  session.write(up.repeat(4));
  await session.wait(/› Android APK/u, 4000, before);
  session.write('\r');
  await session.wait(/Сборка завершена|Сборка выполнена/iu);

  const log = await buildLog(fixture);

  assert.match(log.text, /fixture-out build/u);
  assert.doesNotMatch(session.output(), /Собрать дистрибутив/u);
  session.write('\x03');

  const result = await session.done;

  assert.equal(result.code, 130);
  assertRestored(result, session.output());
});

for (const mode of ['color', 'no-color', 'dumb'] as const) {
  test(`CTL-GO-05: меню сохраняет выбор и терминал в режиме ${mode}`, async (t) => {
    const box = await createSandbox(t, { go: true });
    const session = startPty(t, {
      argv: box.argv(),
      env: {
        ...box.environment,
        TERM: mode === 'dumb' ? 'dumb' : 'xterm-256color',
        NO_COLOR: mode === 'no-color' ? '1' : '',
        LC_ALL: 'ru_RU.UTF-8',
      },
      columns: 82,
    });

    await session.wait(menuTitle);

    const root = session.output();

    assert.match(root, /› Открыть окно/u);
    assert.match(root, /Открыть окно \(legacy\)/u);
    assert.match(root, /Сервер [○●✗]/u);
    assert.match(root, /ПРИЛОЖЕНИЕ/u);
    assert.match(root, /РАЗРАБОТЧИКУ/u);

    if (mode === 'color') {
      assert.match(root, /\x1b\[48;2;27;31;38m/u);
      assert.match(root, /\x1b\[48;2;41;59;67m/u);
    } else {
      assert.doesNotMatch(root, /\x1b\[[\d;]*m/u);
    }
    if (mode === 'dumb') {
      assert.doesNotMatch(root, /\x1b/u);
    }

    const before = session.output().length;

    session.write(down.repeat(2 + qtMenuOffset) + '\r');
    await session.wait(/› Запустить/u, 4000, before);

    const resizedAt = session.output().length;

    session.resize(32);
    await session.wait(/Esc назад/u, 4000, resizedAt);
    assert.ok(visibleLines(session.output().slice(resizedAt)).every((line) => [...line].length < 32));

    const backAt = session.output().length;

    session.write('\x1b');
    await session.wait(/› Сервер/u, 4000, backAt);
    session.write(up + '\x03');

    const result = await session.done;
    const output = session.output();

    assert.equal(result.code, 130);
    assertRestored(result, output);

    if (mode !== 'dumb') {
      assert.equal(output.match(/\x1b\[\?1049h/gu)?.length, 1);
      assert.equal(output.match(/\x1b\[\?1049l/gu)?.length, 1);
    }
  });
}

test('CTL-GO-06: подтверждение уборки листает отчёт и возвращает в меню после отмены', async (t) => {
  const box = await createSandbox(t, { go: true });
  const retention = await retentionFixture(t);
  const earlier = Date.now() - 14 * DAY;
  const names = Array.from({ length: 20 }, (_, index) => 'archive-' + String(index).padStart(2, '0'));

  await Promise.all(names.map((name) => oldTree(retention.artifacts, name, 64, earlier)));

  const session = startPty(t, {
    argv: box.argv(),
    env: {
      ...box.environment,
      GRIGDESK_ARTIFACTS_DIR: retention.artifacts,
      TERM: 'xterm-256color',
      LC_ALL: 'ru_RU.UTF-8',
    },
    columns: 82,
    rows: 17,
  });

  await session.wait(menuTitle);
  session.write(down.repeat(7 + qtMenuOffset) + '\r');
  await session.wait(/PgUp\/PgDn/u);

  const preview = session.output().length;

  session.write('\x1b[F');
  await session.wait(/archive-19/u, 4000, preview);
  await session.wait(/› Отмена/u, 4000, preview);

  const back = session.output().length;

  session.write('\r');
  await session.wait(menuTitle, 4000, back);
  session.write('\x1b');

  const result = await session.done;

  await stat(path.join(retention.artifacts, 'archive-19'));
  assert.equal(result.code, 0);
  assertRestored(result, session.output());
});

test('CTL-GO-03: события сборки идут по fd 3 и не загрязняют stdout', async (t) => {
  const fixture = await terminalBuildFixture(t, true);
  const [file, ...argv] = fixture.argv(['build', 'web']);
  const child = spawn(file!, argv, {
    env: { ...fixture.env, GRIGDESK_CTL_BUILD_OBSERVED: '1' },
    stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
  });

  let stdout = '';
  let events = '';

  child.stdout!.on('data', (data) => stdout += data);
  child.stderr!.resume();
  child.stdio[3]!.on('data', (data) => events += data);

  const [rc] = await once(child, 'close');

  assert.equal(rc, 0);
  assert.match(stdout, /Собран веб/u);
  assert.doesNotMatch(stdout, /start\t|end\t/u);
  assert.equal(events, 'start\tweb.dependencies\nend\tweb.dependencies\t0\n'
    + 'start\tweb.build\nend\tweb.build\t0\n');
});

/**
 * Упаковщик фикстуры требует установленный esbuild, а npm восстанавливает его только с dev-пакетами.
 * Серверная цепочка и Go-сборщики остаются заглушками и не затрагивают живую установку.
 */
async function windowDependenciesFixture(t: Parameters<typeof terminalBuildFixture>[0]) {
  const fixture = await terminalBuildFixture(t, true);
  const desktop = path.join(fixture.root, 'desktop');
  const dependency = path.join(desktop, 'node_modules/esbuild/package.json');
  const npm = path.join(fixture.env.PATH.split(':')[0]!, 'npm');
  const original = await readFile(npm, 'utf8');
  const anchor = 'const failed = failure.command === command && args.includes(failure.argument);';

  assert.ok(original.includes(anchor));
  await writeFile(npm, original.replace(anchor, [
    anchor,
    `const dependency = ${JSON.stringify(dependency)};`,
    `if (process.cwd() === ${JSON.stringify(desktop)} && args.includes('install') && !failed) {`,
    "  if (!args.includes('--include=dev')) process.exit(81);",
    "  fs.mkdirSync(require('node:path').dirname(dependency), { recursive: true });",
    "  fs.writeFileSync(dependency, '{}');",
    '}',
    "if (args.includes('dist') && !fs.existsSync(dependency)) process.exit(82);",
  ].join('\n')));

  for (const name of ['build-factory.sh', 'build-go-utilities.sh']) {
    await writeFile(path.join(fixture.root, 'tools', name), '#!/bin/bash\nexit 0\n');
  }

  return {
    fixture,
    desktop,
    dependency,
  };
}

for (const target of ['all', 'window']) {
  for (const installed of [false, true]) {
    test(`CTL-GO-DEPS: ${target} восстанавливает dev-пакеты окна, node_modules=${installed}`, {
      skip: process.platform !== 'linux',
    }, async (t) => {
      const { fixture, desktop, dependency } = await windowDependenciesFixture(t);

      if (installed) {
        await mkdir(path.join(desktop, 'node_modules'));
      }

      const [file, ...argv] = fixture.argv(['build', target]);
      const result = await completed(spawn(file!, argv, {
        env: {
          ...fixture.env,
          NODE_ENV: 'production',
          npm_config_omit: 'dev',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      }));
      const calls = await fixture.calls();
      const dependencies = calls.findIndex((call: { cwd: string; args: string[] }) =>
        call.cwd === desktop && call.args.includes('install'));
      const packaged = calls.findIndex((call: { args: string[] }) => call.args.includes('dist'));

      assert.equal(result.code, 0, result.stderr);
      await stat(dependency);
      assert.ok(dependencies >= 0);
      assert.ok(packaged > dependencies);
      assert.ok(calls.some((call: { command: string }) => call.command === 'desktop'));
    });
  }

  test(`CTL-GO-DEPS: ${target} сохраняет окно при отказе установки зависимостей`, {
    skip: process.platform !== 'linux',
  }, async (t) => {
    const { fixture } = await windowDependenciesFixture(t);

    await fixture.fail('npm', '--include=dev', 31);

    const [file, ...argv] = fixture.argv(['build', target]);
    const result = await completed(spawn(file!, argv, {
      env: fixture.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    }));
    const calls = await fixture.calls();

    assert.equal(result.code, 31, result.stderr);
    assert.ok(!calls.some((call: { args: string[] }) => call.args.includes('dist')));
    assert.ok(!calls.some((call: { command: string }) => call.command === 'desktop'));
  });
}

test('CTL-GO-04: уборка не трогает живой Node lock и внешнюю цель ссылки', async (t) => {
  const fixture = await createSandbox(t, { go: true });
  const retention = await retentionFixture(t);

  await mkdir(retention.artifacts, { recursive: true });

  const protectedPath = await oldTree(retention.artifacts, 'locked', 87, Date.now() - 14 * DAY);
  const deletable = await oldTree(retention.artifacts, 'expired', 248, Date.now() - 14 * DAY);
  const external = await oldTree(fixture.home, 'external', 31, Date.now() - 14 * DAY);
  const lock = await acquireDirectoryLock(protectedPath + '.lock');

  t.after(() => lock.release());
  await symlink(external, path.join(retention.artifacts, 'linked'));

  const env = { GRIGDESK_ARTIFACTS_DIR: retention.artifacts };
  const preview = await fixture.run(['artifacts-cleanup', '--dry-run', '--json'], env);

  assert.equal(preview.code, 0, preview.stderr);
  assert.equal(JSON.parse(preview.stdout).wouldDeleteBytes, 248);
  await stat(deletable);

  const result = await fixture.run(['artifacts-cleanup', '--json'], env);
  const report = JSON.parse(result.stdout);

  assert.equal(result.code, 0, result.stderr);
  assert.equal(report.freedBytes, 248);
  assert.equal(report.entries.find((entry: { path: string }) => entry.path === 'locked').reason, 'locked');
  await stat(protectedPath);
  await stat(external);
  await assert.rejects(() => stat(deletable), { code: 'ENOENT' });
});
