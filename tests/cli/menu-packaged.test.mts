import assert from 'node:assert/strict';
import { cp, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { legacyCtlManifest } from '../helpers/legacyCtlManifest.mts';
import { buildHelper } from '../../server/scripts/sea/helpers.mts';
import { sourceMenu, repository, menuTitle, launchMenu } from './helpers/menuFixture.mts';
import { startPty, assertRestored } from './helpers/pty.mts';

for (const kind of ['portable', 'release', 'installed']) {
  for (const locale of ['ru_RU.UTF-8', 'en_US.UTF-8']) {
    test(`MP-MOVED/CM-INSTALL: ${kind}, ${locale}, автономное меню после переноса`, async (t) => {
      const box = await sourceMenu(t);
      const initial = path.join(box.home, 'initial-runtime');
      const moved = path.join(box.home, 'moved-runtime');

      await buildHelper({
        root: repository,
        manifest: await legacyCtlManifest(),
        id: 'grigdesk-cli',
        outDir: path.join(initial, 'server/runtime/helpers'),
        workDir: path.join(box.home, 'helper-work'),
      });
      await cp(path.join(box.root, 'VERSION'), path.join(initial, 'VERSION'));
      await mkdir(path.join(initial, 'bin'), { recursive: true });
      await cp(
        path.join(box.root, 'bin/qt-client/grigdesk-qt'),
        path.join(initial, 'bin/qt-client/grigdesk-qt'),
      );

      if (kind === 'portable') {
        await writeFile(path.join(initial, 'bin/bundle.json'), JSON.stringify({ format: 1, kind }));
        await cp(path.join(box.root, 'bin/qt-client/grigdesk-qt'), path.join(initial, 'GrigDesk'));
      } else if (kind === 'release') {
        await writeFile(path.join(initial, 'release.json'), '{}');
      }

      // Случайные маркеры исходников не должны открывать разработку готовой поставки.
      for (const name of kind === 'installed' ? []
        : ['server/src/app.ts', 'client/CMakeLists.txt']) {
        await mkdir(path.dirname(path.join(initial, name)), { recursive: true });
        await writeFile(path.join(initial, name), '{}');
      }

      await rename(initial, moved);

      const entry = path.join(moved, 'server/runtime/helpers/grigdesk-cli.mjs');
      const session = startPty(t, {
        argv: [process.execPath, entry],
        env: {
          ...box.environment,
          LC_ALL: '',
          LC_MESSAGES: '',
          LANG: locale,
          TERM: 'xterm',
        },
        cwd: '/',
      });

      await session.wait(menuTitle);
      assert.ok(session.output().includes((await readFile(path.join(moved, 'VERSION'), 'utf8')).trim()));
      assert.doesNotMatch(session.output(),
        /Сборка|Разработка|Дистрибутив|Distribution|Development|Build ›/iu);
      assert.match(session.output(), locale.startsWith('ru') ? /Открыть окно/u : /Open.*window/iu);
      assert.ok(!box.calls().some((call) => call.startsWith('app ')));
      session.write('\r');

      const result = await session.done;

      assert.equal(result.code, 0, session.output());
      assertRestored(result, session.output());
      await box.waitFor(() => box.calls().some((call) => call.startsWith('app ')));

      const expected = kind === 'portable' ? 'app ' : `app --local ${box.port}`;

      assert.ok(box.calls().includes(expected));
    });
  }
}

test('MP-MOVED барьер: собранный helper без TTY показывает справку после переноса', async (t) => {
  const box = await sourceMenu(t);
  const initial = path.join(box.home, 'initial-runtime');
  const moved = path.join(box.home, 'moved-runtime');

  await buildHelper({
    root: repository,
    manifest: await legacyCtlManifest(),
    id: 'grigdesk-cli',
    outDir: path.join(initial, 'server/runtime/helpers'),
    workDir: path.join(box.home, 'helper-work'),
  });
  await cp(path.join(box.root, 'VERSION'), path.join(initial, 'VERSION'));
  await mkdir(path.join(initial, 'bin'), { recursive: true });
  await cp(path.join(box.root, 'bin/qt-client/grigdesk-qt'), path.join(initial, 'bin/qt-client/grigdesk-qt'));
  await rename(initial, moved);

  const session = startPty(t, {
    argv: [process.execPath, path.join(moved, 'server/runtime/helpers/grigdesk-cli.mjs')],
    env: box.environment,
    inputTTY: false,
    outputTTY: false,
  });
  const result = await session.done;

  assert.equal(result.code, 0, session.output());
  assert.doesNotMatch(session.output(), menuTitle);
  assert.match(session.output(), /grigdesk-ctl server start/u);
  assert.deepEqual(box.calls(), []);
  assert.deepEqual(box.requests(), []);
});

const { installedFixture, pinnedKeyHook } = await import('../helpers/installedUpdateFixture.mjs');
const { execFile } = await import('node:child_process');
const { promisify } = await import('node:util');

 test('CLI-HEADLESS: installed status без DISPLAY, source cwd и сетевых вызовов', async (t) => {
  const box = await installedFixture(t, { mode: 'server' });
  const hook = await pinnedKeyHook(box.temporary, box.release.publicKeyPem);
  const entry = path.join(box.temporary, 'headless-status.mjs');
  const cliUrl = new URL('../../tests/fixtures/legacy-ctl/cli/installedCli.ts', import.meta.url).href;

  await writeFile(entry, [
    'globalThis.fetch = async () => { throw new Error("Неожиданная сеть status"); };',
    `const { runInstalledCli } = await import(${JSON.stringify(cliUrl)});`,
    `process.exitCode = await runInstalledCli(${JSON.stringify(box.root)},`,
    "  ['server', 'update-status', '--json']);",
  ].join('\n'));

  const result = await promisify(execFile)(process.execPath, ['--import', hook, entry], {
    env: {
      HOME: box.temporary,
      PATH: '/usr/bin:/bin',
      LANG: 'C.UTF-8',
      TERM: 'dumb',
    },
    cwd: box.temporary,
    timeout: 5000,
  });
  const status = JSON.parse(result.stdout);

  assert.equal(status.installed.server, '0.2.0');
  assert.equal(status.check.state, 'unknown');
  assert.equal(status.job, null);
  assert.equal(result.stderr, '');
  await box.preserved();
});
