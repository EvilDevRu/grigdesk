import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { fixtureGo } from '../../helpers/goBuildFixture.mts';

const execute = promisify(execFile);
const repository = path.resolve(import.meta.dirname, '../../..');
const sourceMarkers = ['server/src/app.ts', 'client/CMakeLists.txt'];
const archiveBytes = Buffer.from('тестовый закреплённый архив');

// Продуктовая версия ELF обязана совпадать с VERSION: runtime-env проверяет её при
// выборе сервера, и захардкоженное значение в фикстуре разъезжалось при бампе.
const productVersion = readFileSync(path.join(repository, 'VERSION'), 'utf8').trim();

const metadata = {
  format: 1,
  hostContract: 1,
  version: productVersion,
  packagingVersion: 2,
  packageId: 'a'.repeat(64),
  runtime: {
    node: '24.21.0',
    abi: '137',
    platform: 'linux',
    arch: 'x64',
  },
  capabilities: ['api', 'ipc', 'helpers', 'engine'],
  engine: { protocol: 'route-v2', sha256: 'b'.repeat(64) },
  payload: {
    sha256: 'c'.repeat(64),
    size: 12,
    entryCount: 1,
  },
};

/**
 * Команды пишут структурированный argv вместо сборки или управления процессами.
 * Сбой задаётся файлом внутри фикстуры и не требует новых переменных продукта.
 */
async function commandStub(file, command, calls, failure, effect = []) {
  await fs.writeFile(file, [
    `#!${process.execPath}`,
    'const fs = require("node:fs");',
    `const command = ${JSON.stringify(command)};`,
    'const args = process.argv.slice(2);',
    'const event = { command, args, cwd: process.cwd() };',
    `fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(event) + "\\n");`,
    `const failure = JSON.parse(fs.readFileSync(${JSON.stringify(failure)}, "utf8"));`,
    'const failed = failure.command === command && args.includes(failure.argument);',
    ...effect,
    'process.exit(failure.command === command && args.includes(failure.argument) ? failure.code : 0);',
  ].join('\n'), { mode: 0o755 });
}

/**
 * Весь checkout, ELF и HOME/XDG находятся в os.tmpdir, живой установки здесь нет.
 * Настоящий маленький ELF даёт metadata, но отказывает при попытке подготовки runtime.
 */
export async function fixture(t, { source = true, binary = true, release = false } = {}) {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'grigdesk-ctl-build-'));
  const root = path.join(temporary, 'source with spaces');
  const home = path.join(temporary, 'home');
  const stubs = path.join(temporary, 'commands');
  const callsFile = path.join(temporary, 'calls.jsonl');
  const failure = path.join(temporary, 'failure.json');

  t.after(() => fs.rm(temporary, { recursive: true, force: true }));
  await fs.cp(path.join(repository, 'deploy'), path.join(root, 'deploy'), { recursive: true });

  for (const directory of ['bin', 'tools', 'server/src', 'server/node_modules',
    'client', 'server/scripts', 'server/build', 'server/src/lib']) {
    await fs.mkdir(path.join(root, directory), { recursive: true });
  }

  await fs.mkdir(home);
  await fs.mkdir(stubs);
  await fs.writeFile(callsFile, '');
  await fs.writeFile(failure, '{}');

  const ctl = path.join(root, 'bin/grigdesk-ctl');

  await fs.copyFile(fixtureGo('grigdesk-ctl'), ctl);
  await fs.copyFile(path.join(repository, 'VERSION'), path.join(root, 'VERSION'));
  await fs.cp(path.join(repository, 'shared'), path.join(root, 'shared'), { recursive: true });

  await fs.copyFile(path.join(repository, 'server/scripts/ctlBuild.mts'),
    path.join(root, 'server/scripts/ctlBuild.mts'));

  if (source) {
    for (const marker of sourceMarkers) {
      await fs.writeFile(path.join(root, marker), '{}\n');
    }
  }

  const template = path.join(temporary, 'server-fixture');

  {
    const entry = path.join(temporary, 'server.c');

    await fs.writeFile(entry, [
      '#include <stdio.h>',
      '#include <string.h>',
      'int main(int argc, char **argv) {',
      '  if (argc > 1 && !strcmp(argv[1], "--runtime-info")) {',
      `    puts(${JSON.stringify(JSON.stringify(metadata))});`,
      '    return 0;',
      '  }',
      '  return 96;',
      '}',
    ].join('\n'));
    await execute('cc', [entry, '-o', template]);
  }

  if (binary) {
    await fs.copyFile(template, path.join(root, 'bin/grigdesk-server'));
  }

  if (release) {
    await fs.writeFile(path.join(root, 'release.json'), '{}', { mode: 0o644 });
    await fs.mkdir(path.join(root, 'runtime/node/bin'), { recursive: true });
    await fs.symlink(process.execPath, path.join(root, 'runtime/node/bin/node'));
    await fs.writeFile(path.join(root, 'server/grigdesk-server'), '#!/bin/bash\nexit 0\n', { mode: 0o755 });
  }

  for (const command of ['npm', 'systemctl', 'kill', 'xdg-open']) {
    const effect = command === 'npm' ? [
      // Установщик серверного ELF публикует файл по аргументу --target.
      'if (!failed && args.includes("install:binary")) {',
      '  const target = args[args.indexOf("--target") + 1];',
      `  fs.copyFileSync(${JSON.stringify(template)}, target);`,
      '}',
    ] : [];

    await commandStub(path.join(stubs, command), command, callsFile, failure, effect);
  }

  for (const command of ['mobile', 'release']) {
    await commandStub(path.join(root, 'tools', command), command, callsFile, failure);
  }

  await commandStub(path.join(stubs, 'cmake'), 'cmake', callsFile, failure, [
    'if (!failed && args[0] === "--build") {',
    '  const path = require("node:path");',
    '  fs.writeFileSync(path.join(args[1], "grigdesk-qt"), "#!/bin/sh\\nexit 0\\n", { mode: 0o755 });',
    '  fs.writeFileSync(path.join(args[1], "libgrigdesk_core.so"), "");',
    '}',
  ]);

  for (const name of ['factory', 'go-utilities']) {
    await commandStub(path.join(stubs, name), name, callsFile, failure);
    await fs.writeFile(path.join(root, 'tools', `build-${name}.sh`), `exec ${name} "$@"\n`);
  }

  const env = {
    PATH: `${stubs}:${path.dirname(process.execPath)}:/usr/bin:/bin`,
    HOME: home,
    XDG_CACHE_HOME: path.join(temporary, 'cache with spaces'),
    XDG_CONFIG_HOME: path.join(temporary, 'config'),
    XDG_DATA_HOME: path.join(temporary, 'data'),
    GRIGDESK_HOME: path.join(temporary, 'grigdesk'),
    npm_config_cache: path.join(temporary, 'npm'),
  };

  await fs.writeFile(path.join(root, 'server/build/node-runtime.json'), JSON.stringify({
    version: '24.21.0',
    platform: 'linux-x64',
    sha256: createHash('sha256').update(archiveBytes).digest('hex'),
  }));

  for (const base of [env.XDG_CACHE_HOME, path.join(home, '.cache')]) {
    const cache = path.join(base, 'grigdesk/server-binary/cache');

    await fs.mkdir(cache, { recursive: true });
    await fs.writeFile(path.join(cache, 'node-v24.21.0-linux-x64.tar.xz'), archiveBytes);
  }

  return {
    root,
    ctl,
    env,
    calls: async () => {
      const content = await fs.readFile(callsFile, 'utf8');

      return content.trim().split('\n').filter(Boolean).map(JSON.parse);
    },
    fail: (command, argument, code) => fs.writeFile(failure, JSON.stringify({
      command,
      argument,
      code,
    })),
    run: async (args, extra = {}) => {
      try {
        return { code: 0, ...await execute(ctl, args, {
          env: { ...env, ...extra },
          cwd: '/',
          timeout: 15000,
        }) };
      } catch (error) {
        return {
          code: error.code,
          stdout: error.stdout ?? '',
          stderr: error.stderr ?? '',
        };
      }
    },
  };
}

/**
 * После начальной подготовки независимые цепочки могут чередоваться.
 * Для каждой цепочки проверяются аргументы, каталог и порядок команд.
 */
export function expectedAllPhases(box) {
  const [deps, ...server] = expectedBuildCalls(box, 'server');
  const tracks = [
    server,
    [{
      command: 'go-utilities',
      args: [path.join(box.root, 'bin/utilities')],
      cwd: box.root,
    }],
  ];

  if (process.platform === 'linux') {
    tracks.push(expectedBuildCalls(box, 'qt'));
  }

  return { deps: [deps], tracks };
}

/**
 * Отделяет обязательную подготовку от параллельных цепочек сборки.
 * Сопоставляет вызов только один раз и запрещает пропуски и лишние команды.
 */
export function assertInterleavedPhases(actual, phases) {
  const middle = actual.slice(phases.deps.length);

  assert.deepEqual(actual.slice(0, phases.deps.length), phases.deps);

  const remaining = [...middle];

  for (const track of phases.tracks) {
    const found = [];

    for (const call of track) {
      const index = remaining.findIndex((item) => item.command === call.command
        && item.cwd === call.cwd && JSON.stringify(item.args) === JSON.stringify(call.args));

      assert.ok(index >= 0, `Отсутствует вызов сборки: ${JSON.stringify(call)}`);
      found.push(index);
    }

    assert.deepEqual(found, [...found].sort((a, b) => a - b), 'Нарушен порядок внутри цепочки');

    for (const index of found.reverse()) {
      remaining.splice(index, 1);
    }
  }

  assert.deepEqual(remaining, [], 'Лишние вызовы вне ожидаемых цепочек');
}

/**
 * Для Qt нужны только настройка и сборка через CMake.
 * Зависимости npm нужны только серверу.
 */
export function expectedBuildCalls({ root, env }, target) {
  const dir = path.join(root, 'bin/qt-client');
  const server = path.join(root, 'server');
  const cache = path.join(env.XDG_CACHE_HOME, 'grigdesk/server-binary');
  const call = (command, args, cwd = root) => ({
    command,
    args,
    cwd,
  });
  const dependencies = call('npm', ['install', '--no-audit', '--no-fund'], server);

  if (target === 'apk') {
    return [call('mobile', ['build'])];
  }

  if (target === 'qt' || target === 'window') {
    return [
      call('cmake', [
        '-S', path.join(root, 'client'), '-B', dir, '-G', 'Ninja',
        '-DCMAKE_BUILD_TYPE=Release', '-DBUILD_TESTING=OFF',
      ]),
      call('cmake', ['--build', dir, '--target', 'grigdesk-qt', '--parallel', '3']),
    ];
  }

  const factory = call('factory', [path.join(root, 'bin')]);

  if (target === 'factory') {
    return [factory];
  }

  assert.equal(target, 'server');

  const candidate = process.platform === 'linux' && process.arch === 'x64'
    ? ['--factory-candidate', path.join(root, 'bin/factory')] : [];

  return [
    dependencies,
    factory,
    call('npm', [
      '--prefix', server, 'run', 'build:binary', '--',
      '--out-dir', path.join(cache, 'out'), '--cache-dir', path.join(cache, 'cache'), ...candidate,
    ]),
    call('npm', [
      '--prefix', server, 'run', 'install:binary', '--',
      '--binary', path.join(cache, 'out/grigdesk-server'), '--target', path.join(root, 'bin/grigdesk-server'),
      '--releases-dir', path.join(env.GRIGDESK_HOME, 'runtimes/server/releases'),
    ]),
  ];
}
