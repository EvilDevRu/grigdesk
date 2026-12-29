import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { fixture, expectedBuildCalls, expectedAllPhases, assertInterleavedPhases } from './helpers/ctlBuildFixture.js';

const sourceMarkers = ['server/src/app.ts', 'client/CMakeLists.txt'];

test('build: установка сервера не получает путь внешнего исполнителя', async (t) => {
  const box = await fixture(t);
  const binary = path.join(box.root, 'custom executor');
  const result = await box.run(['build', 'server'], { GRIGDESK_DEEPSEEK_BIN: binary });
  const install = (await box.calls()).find((call) => call.args.includes('install:binary'));

  assert.equal(result.code, 0, result.stderr);
  assert.equal(install.args.includes(binary), false);
  assert.equal(install.args.includes('--glm-mode'), false);
});

test('build: прежняя цель web недоступна с установленным сервером и без него', async (t) => {
  for (const binary of [true, false]) {
    const box = await fixture(t, { binary });
    const result = await box.run(['build', 'web']);

    assert.equal(result.code, 2, result.stderr);
    assert.deepEqual(await box.calls(), []);
  }
});

test('build: без каждого признака исходников ctl отказывает до запуска сборщиков', async (t) => {
  for (const marker of sourceMarkers) {
    const box = await fixture(t);

    await fs.rm(path.join(box.root, marker));

    for (const command of ['dev', 'build', 'deps', 'mobile', 'release']) {
      const result = await box.run([command]);

      assert.equal(result.code, 1);
      assert.match(result.stderr, /checkout/);
      assert.deepEqual(await box.calls(), []);
    }
  }
});

test('build: release.json сохраняет отказ готовой поставки даже с признаками исходников', async (t) => {
  for (const binary of [false, true]) {
    const box = await fixture(t, { binary, release: true });
    const result = await box.run(['build']);

    assert.equal(result.code, 2);
    assert.match(result.stderr, /исходник|комплект|установк/iu);
    assert.deepEqual(await box.calls(), []);
  }
});

test('build: --help и -h в исходниках не вызывают сборку и установку', async (t) => {
  for (const binary of [false, true]) {
    const box = await fixture(t, { binary });

    for (const [target, flag] of [['window', '--help'], ['window', '-h'], ['apk', '--help']]) {
      const result = await box.run(['build', target, flag]);

      assert.equal(result.code, 0, result.stderr);
      assert.match(result.stdout, /grigdesk-ctl build/);
      assert.deepEqual(await box.calls(), []);
    }
  }
});

test('build: deps/mobile/release в исходниках обходят установленный ELF', async (t) => {
  for (const command of ['deps', 'mobile', 'release']) {
    const box = await fixture(t);
    const result = await box.run([command]);

    assert.equal(result.code, 0, result.stderr);
    assert.ok((await box.calls()).length > 0);
  }
});

test('build: all собирает сервер, клиент Qt и утилиты Go параллельными цепочками', async (t) => {
  for (const target of [undefined, 'all']) {
    const box = await fixture(t);
    const result = await box.run(['build', ...target ? [target] : []]);

    assert.equal(result.code, 0, `${target}: ${result.stderr}`);
    assertInterleavedPhases(await box.calls(), expectedAllPhases(box));
    assert.match(result.stdout, /grigdesk-ctl desktop use-server/u);
    await assert.rejects(fs.stat(path.join(box.env.XDG_DATA_HOME, 'grigdesk/desktop')), { code: 'ENOENT' });
  }
});

test('build: отдельные цели соблюдают точный порядок и argv', async (t) => {
  const targets = ['server', 'apk', 'factory'];

  if (process.platform === 'linux') {
    targets.push('window', 'qt');
  }

  for (const target of targets) {
    const box = await fixture(t);
    const result = await box.run(['build', target]);

    assert.equal(result.code, 0, `${target}: ${result.stderr}`);
    assert.deepEqual(await box.calls(), expectedBuildCalls(box, target));

    if (target === 'window' || target === 'qt') {
      assert.match(result.stdout, /qt-client\/grigdesk-qt/);
      await fs.stat(path.join(box.root, 'bin/qt-client/.ctl-ready'));
    } else if (target === 'server') {
      assert.match(result.stdout, /desktop use-server/);
    } else {
      assert.doesNotMatch(result.stdout, /use-server/);
    }
  }
});

test('build: неизвестная цель и лишний аргумент дают код 2 до эффектов', async (t) => {
  for (const tail of [['unknown'], ['--unknown'], [''], ['server', 'web'], ['all', 'extra'],
    ['apk', 'extra']]) {
    const box = await fixture(t);
    const result = await box.run(['build', ...tail]);

    assert.equal(result.code, 2, `${JSON.stringify(tail)}: ${result.stderr}`);
    assert.match(result.stderr, /build \[all\|server\|window\|factory\|apk\|qt\]/);
    assert.deepEqual(await box.calls(), []);
  }
});

test('build: отказ подготовки зависимостей останавливает server и all до сборки', async (t) => {
  for (const target of ['server', 'all']) {
    const box = await fixture(t);

    await box.fail('npm', 'install', 28);

    const result = await box.run(['build', target]);

    assert.equal(result.code, 28, result.stderr);
    assert.deepEqual(await box.calls(), [{
      command: 'npm',
      cwd: path.join(box.root, 'server'),
      args: ['install', '--no-audit', '--no-fund'],
    }]);
    assert.doesNotMatch(result.stdout, /Поставлен|Поставлены/u);
  }
});

test('build: ошибка одной цепочки сохраняет её код и не отменяет независимые сборки', async (t) => {
  const failures = [
    ['npm', 'build:binary', 21],
    ['npm', 'install:binary', 22],
  ];

  if (process.platform === 'linux') {
    failures.push(['cmake', '-S', 24], ['cmake', '--build', 25]);
  }

  for (const [command, argument, code] of failures) {
    const box = await fixture(t);

    await box.fail(command, argument, code);

    const result = await box.run(['build', 'all']);
    const calls = await box.calls();

    assert.equal(result.code, code, result.stderr);
    assert.ok(calls.some((call) => call.command === 'go-utilities'));
    assert.ok(calls.some((call) => call.command === 'factory'));

    if (process.platform === 'linux') {
      assert.ok(calls.some((call) => call.command === 'cmake'));
    }

    assert.doesNotMatch(result.stdout, /Собраны сервер|use-server/u);
  }
});

test('build all: утилиты Go возвращают свой код, а профиль клиента не меняется', async (t) => {
  const box = await fixture(t);
  const file = path.join(box.env.XDG_DATA_HOME, 'grigdesk/desktop/runtime.json');

  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, 'user-selection');
  await box.fail('go-utilities', path.join(box.root, 'bin/utilities'), 26);

  const result = await box.run(['build', 'all']);

  assert.equal(result.code, 26, result.stderr);
  assert.equal(await fs.readFile(file, 'utf8'), 'user-selection');
  assert.deepEqual(await fs.readdir(path.dirname(file)), ['runtime.json']);
});

test('build all: при отсутствии зависимостей сервера npm ставит их перед сборкой', async (t) => {
  const box = await fixture(t);

  await fs.rm(path.join(box.root, 'server/node_modules'), { recursive: true });

  const result = await box.run(['build']);
  const calls = (await box.calls()).filter((item) => item.cwd === path.join(box.root, 'server'));

  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(calls.map((item) => item.args), [
    ['install', '--no-audit', '--no-fund'],
  ]);
});

test('build server: D и кэш по умолчанию вычисляются из временного HOME', async (t) => {
  const box = await fixture(t);
  const result = await box.run(['build', 'server'], {
    GRIGDESK_HOME: undefined,
    XDG_CACHE_HOME: undefined,
  });
  const expected = expectedBuildCalls({
    ...box,
    env: {
      ...box.env,
      GRIGDESK_HOME: path.join(box.env.HOME, '.grigdesk'),
      XDG_CACHE_HOME: path.join(box.env.HOME, '.cache'),
    },
  }, 'server');

  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(await box.calls(), expected);
});

test('build server: отказ подготовки Node валит только серверную цепочку all', async (t) => {
  const box = await fixture(t);

  await fs.writeFile(path.join(box.root, 'server/build/node-runtime.json'), '{}');

  const result = await box.run(['build']);
  const calls = await box.calls();

  assert.equal(result.code, 1);
  assert.match(result.stderr, /Некорректный.*node-runtime/);
  assert.ok(!calls.some((call) => call.args.includes('build:binary')
    || call.args.includes('install:binary')));
  assert.ok(calls.some((call) => call.command === 'go-utilities'));

  if (process.platform === 'linux') {
    assert.ok(calls.some((call) => call.command === 'cmake'));
  }
});

test('build server: подсказка выбора только для другого descriptor, файл не меняется', async (t) => {
  for (const kind of ['missing', 'v3', 'foreign', 'v4']) {
    const box = await fixture(t);
    const binary = path.join(box.root, 'bin/grigdesk-server');
    const descriptor = kind === 'v3' ? {
      version: 3,
      kind: 'sea',
      root: '/legacy',
      home: box.env.GRIGDESK_HOME,
    } : {
      version: 4,
      kind: 'binary',
      binary: kind === 'foreign' ? '/other/bin/grigdesk-server' : binary,
      home: box.env.GRIGDESK_HOME,
      cliPaths: [],
    };
    const file = path.join(box.env.XDG_DATA_HOME, 'grigdesk/desktop/runtime.json');
    const text = JSON.stringify(descriptor);

    if (kind !== 'missing') {
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, text);
    }

    const result = await box.run(['build', 'server']);

    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(await box.calls(), expectedBuildCalls(box, 'server'));

    if (kind === 'v4') {
      assert.doesNotMatch(result.stdout, /grigdesk-ctl desktop use-server/);
    } else {
      assert.match(result.stdout, /grigdesk-ctl desktop use-server /);
    }

    if (kind !== 'missing') {
      assert.equal(await fs.readFile(file, 'utf8'), text);
      assert.deepEqual(await fs.readdir(path.dirname(file)), ['runtime.json']);
    } else {
      await assert.rejects(fs.stat(file), { code: 'ENOENT' });
    }
  }
});
