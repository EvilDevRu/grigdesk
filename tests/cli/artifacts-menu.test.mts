import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createPublicKey, randomUUID } from 'node:crypto';
import fs, { copyFile, mkdir, readFile, rename, rmdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test, { type TestContext } from 'node:test';

import { cliTranslator } from '../../cli/i18n.ts';
import { acquireDirectoryLock } from '../../shared/node/directoryLock.ts';
import { DAY, oldTree, present, treeSnapshot } from '../helpers/deepseekRetentionFixture.mts';
import { buildTestGo } from '../helpers/goBuildFixture.mts';
import { signedIndex } from '../helpers/releaseV2Fixture.mjs';
import { down, exitMenus, menuTitle, up, visibleLines } from './helpers/menuFixture.mts';
import { assertRestored, startPty } from './helpers/pty.mts';
import { completed } from './helpers/sandbox.mts';
import { enterCleanup, step, storageFixture } from './helpers/storageFixture.mts';

const linux = { skip: process.platform !== 'linux' };
const cleanupTitle = /Уборка артефактов|Artifacts cleanup/u;
const topics = /Старые сборки|Old builds/u;
const emptySelection = /Проверить выбор \(0\)|Review selection \(0\)/u;
const selected = /Проверить выбор \(1\)|Review selection \(1\)/u;
const choice = /› (?:Отмена|Cancel) *(?:\x1b\[K)?\r?\n/u;
const deletion = /^ *(?:Удалить папки целиком|Delete entire folders) *(?:\x1b\[K)?\r?$/mu;
const done = /Освобождено|Freed/u;
const resume = /Enter или Esc|Enter or Esc/u;

type Fixture = Awaited<ReturnType<typeof storageFixture>>;

/**
 * В PTY работает тот же Go-бинарник и тот же серверный просмотр, что в сценариях без меню.
 * Состояние каждого теста принадлежит его частному HOME.
 */
async function openTopics(t: TestContext, fixture: Fixture, locale: string, columns = 80, term = 'dumb') {
  const { box, env } = fixture;
  const session = startPty(t, {
    argv: box.argv(),
    env: {
      ...box.environment,
      ...env,
      LC_ALL: locale,
      TERM: term,
      NO_COLOR: '1',
    },
    columns,
    rows: 40,
  });

  await session.wait(menuTitle);
  await session.wait(cleanupTitle);
  await step(session, enterCleanup, topics);

  return session;
}

/**
 * Сервер считает выделенные блоки папки и файла, включая служебное место каталога.
 * Опорное значение получаем с того же диска без вызова кода уборки.
 */
async function allocated(directory: string) {
  const folder = await stat(directory);
  const file = await stat(path.join(directory, 'sentinel'));

  return (folder.blocks + file.blocks) * 512;
}

/**
 * Из двух папок старше порога только одна. Отметка клавишей Enter и переход к проверке
 * оставляют отмену действием по умолчанию до явного перевода курсора.
 */
async function menuFixture(t: TestContext, locale: string, columns = 80, term = 'dumb') {
  const fixture = await storageFixture(t);
  const { artifacts } = fixture;
  const old = await oldTree(artifacts, 'old', 4096);
  const young = await oldTree(artifacts, 'young', 17, Date.now() - 6 * DAY);
  const session = await openTopics(t, fixture, locale, columns, term);

  await step(session, down + '\r', emptySelection);
  await step(session, '\r', selected);

  const before = session.output().length;

  await step(session, 'v', choice);
  await session.wait(deletion, 4000, before);

  return {
    artifacts,
    old,
    young,
    session,
    before,
  };
}

/**
 * Длинный корень может занимать несколько строк. Проверяем весь путь без потери символов
 * и правила, реально присланные сервером, отдельно от чисел в имени временной папки.
 */
async function assertPreview(output: string, artifacts: string, old: string) {
  const text = visibleLines(output).map((line) => line.trim()).join('');

  assert.ok(text.includes(artifacts), 'Preview должен показать выбранный root');
  assert.match(output, /old/u);
  assert.doesNotMatch(output, /young/u);
  assert.ok(output.includes(((await allocated(old)) / 1024).toFixed(1)));
  assert.match(output, /(?:Старше|Older than) 7d/u);
  assert.match(output, /поколений кэша 3|keep 3 cache generations/u);
}

for (const locale of ['ru_RU.UTF-8', 'en_US.UTF-8']) {
  for (const cancellation of ['enter', 'escape', 'eof', 'interrupt', 'terminate'] as const) {
    test(`AM-CONFIRM: ${locale}, отмена ${cancellation} сохраняет old и termios`, linux, async (t) => {
      const { artifacts, old, session, before } = await menuFixture(t, locale);

      await assertPreview(session.output().slice(before), artifacts, old);
      assert.equal(await present(old), true);

      const snapshot = await treeSnapshot(artifacts);

      const cancelledAt = session.output().length;

      if (cancellation === 'interrupt' || cancellation === 'terminate') {
        session.signal(cancellation === 'interrupt' ? 'SIGINT' : 'SIGTERM');
      } else if (cancellation === 'eof') {
        session.endInput();
      } else {
        session.write(cancellation === 'enter' ? '\r' : '\x1b');
      }

      if (cancellation === 'enter' || cancellation === 'escape') {
        await session.wait(selected, 4000, cancelledAt);
      }

      const result = cancellation === 'enter' || cancellation === 'escape'
        ? await exitMenus(session) : await session.done;

      assert.equal(result.code, cancellation === 'interrupt' ? 130 : cancellation === 'terminate' ? 143 : 0);
      assertRestored(result, session.output());
      assert.deepEqual(await treeSnapshot(artifacts), snapshot);
    });
  }

  test(`AM-CONFIRM: ${locale}, явное удаление сохраняет young и показывает результат`, linux, async (t) => {
    const { artifacts, old, young, session, before } = await menuFixture(t, locale);

    await assertPreview(session.output().slice(before), artifacts, old);
    assert.equal(await present(old), true);

    const confirmed = session.output().length;

    session.write(down + '\r');
    await session.wait(done, 4000, confirmed);
    await session.wait(resume, 4000, confirmed);
    assert.equal(await present(old), false);
    assert.equal(await present(young), true);
    assert.equal(session.finished(), false, 'Результат остаётся до Enter/Esc');

    const result = await exitMenus(session);

    assert.equal(result.code, 0);
    assertRestored(result, session.output());
  });
}

test('AM-RECHECK: настоящий lock после preview сохраняет old и чужой token', linux, async (t) => {
  const { old, session } = await menuFixture(t, 'ru_RU.UTF-8');
  const lock = await acquireDirectoryLock(`${old}.lock`, { waitMs: 0 });

  t.after(() => lock.release());

  const owner = await readFile(`${old}.lock/owner.json`, 'utf8');
  const before = session.output().length;

  session.write(down + '\r');
  await session.wait(/занят|блокиров|locked|busy/iu, 4000, before);
  assert.equal(await present(old), true);
  assert.equal(await readFile(`${old}.lock/owner.json`, 'utf8'), owner);

  const result = await exitMenus(session);

  assert.equal(result.code, 0);
  assertRestored(result, session.output());
});

test('AM-SESSION: истёкшая сессия блокирует удаление после явного выбора', linux, async (t) => {
  const fixture = await storageFixture(t);
  const { sessions, artifacts, calls, invoke } = fixture;
  const old = await oldTree(artifacts, 'preserved');
  const session = await openTopics(t, fixture, 'ru_RU.UTF-8');

  await step(session, down + '\r', emptySelection);
  await step(session, '\r', selected);
  await step(session, 'v', choice);
  assert.equal(sessions.size, 1);

  for (const [id, expires] of sessions) {
    assert.ok(expires <= Date.now() + 600_000);
    sessions.set(id, Date.now() - 1);
  }

  await step(session, down + '\r', /Сессия истекла/u);
  await session.wait(resume);
  assert.equal(calls.filter((url) => url.endsWith('/cleanups')).length, 1);
  assert.equal(calls.filter((url) => url.startsWith('/api/auth/window-session')).length, 1);
  assertRestored(await exitMenus(session), session.output());
  await stat(old);

  const review = await invoke('--json');

  assert.equal(review.code, 0, review.stderr);
  assert.equal(JSON.parse(review.stdout).selected, 1);
  await stat(old);
});

test('AM-SCROLL: подсветка действий сохраняется на последней странице', linux, async (t) => {
  const { box, artifacts, env } = await storageFixture(t);
  const names = Array.from({ length: 32 }, (_, index) => 'old-' + String(index).padStart(2, '0'));
  const trees = await Promise.all(names.map((name) => oldTree(artifacts, name)));
  const session = startPty(t, {
    argv: box.argv(),
    env: {
      ...box.environment,
      ...env,
      TERM: 'xterm-256color',
    },
    rows: 18,
  });
  const highlighted = /\x1b\[48;2;41;59;67m[^\r\n]*› Отмена/u;
  const accept = /\x1b\[48;2;41;59;67m[^\r\n]*› Удалить папки целиком/u;

  await session.wait(menuTitle);
  await step(session, enterCleanup, topics);
  await step(session, down + '\r', emptySelection);
  await step(session, up.repeat(3) + '\r', /Проверить выбор \(32\)/u);
  await step(session, '\r', highlighted);
  assert.doesNotMatch(session.output(), /old-31/u);

  const scrolled = session.output().length;

  await step(session, '\x1b[6~', highlighted);
  assert.doesNotMatch(session.output().slice(scrolled), /old-00|old-31/u);

  const end = session.output().length;

  await step(session, '\x1b[F', highlighted);
  assert.match(session.output().slice(end), /old-31/u);
  assert.match(session.output().slice(end), /Выбрано 32 · можно освободить/u);

  const active = session.output().length;

  await step(session, down + 'Д', accept);
  assert.match(session.output().slice(active), /old-31/u);
  assert.doesNotMatch(session.output().slice(active), /› Отмена/u);

  const result = await exitMenus(session);

  await Promise.all(trees.map((tree) => stat(tree)));
  assert.equal(result.code, 0);
  assertRestored(result, session.output());
});

test('AM-PARTIAL: недоступная папка остаётся, убираются только показанные кандидаты', linux, async (t) => {
  const fixture = await storageFixture(t);
  const { artifacts } = fixture;
  const denied = await oldTree(artifacts, 'denied');
  const allowed = await oldTree(artifacts, 'allowed');
  const original = fs.lstat;
  const failure = t.mock.method(fs, 'lstat', async (...args: Parameters<typeof original>) => {
    if (args[0] === denied) {
      throw Object.assign(new Error('Тестовый EACCES'), { code: 'EACCES' });
    }

    return Reflect.apply(original, fs, args);
  });
  const session = await openTopics(t, fixture, 'ru_RU.UTF-8');

  await step(session, down + '\r', emptySelection);
  failure.mock.restore();
  await step(session, up.repeat(2) + '\r', /denied.*ошибка/iu);
  await step(session, '\x1b', emptySelection);
  await step(session, up + '\r', selected);
  await step(session, 'v', choice);

  const unseen = await oldTree(artifacts, 'unseen');

  await step(session, down + '\r', done);
  assert.equal(await present(allowed), false);
  assert.equal(await present(denied), true);
  assert.equal(await present(unseen), true);

  const result = await exitMenus(session);

  assert.equal(result.code, 0);
  assertRestored(result, session.output());
});

for (const locale of ['ru_RU.UTF-8', 'en_US.UTF-8']) {
  for (const columns of [40, 80]) {
    for (const term of ['dumb', 'xterm-256color']) {
      test(`AM-WIDTH: ${locale}, ${columns}, ${term}/NO_COLOR — preview и результат`, linux, async (t) => {
        const { old, session, before } = await menuFixture(t, locale, columns, term);
        const output = session.output().slice(before);

        assert.match(output, /old/u);
        assert.match(output, choice);
        assert.match(output, deletion);
        assert.doesNotMatch(output, /\x1b\[[0-9;]*m/u);

        for (const line of visibleLines(output)) {
          assert.ok([...line].length <= columns, `Строка шире ${columns}: ${line}`);
        }

        const confirmed = session.output().length;

        session.write(down + '\r');
        await session.wait(done, 4000, confirmed);
        await session.wait(resume, 4000, confirmed);

        const resultOutput = session.output().slice(confirmed);

        assert.doesNotMatch(resultOutput, /\x1b\[[0-9;]*m/u);

        for (const line of visibleLines(resultOutput)) {
          assert.ok([...line].length <= columns, `Строка результата шире ${columns}: ${line}`);
        }

        assert.equal(await present(old), false);

        const result = await exitMenus(session);

        assert.equal(result.code, 0);
        assertRestored(result, session.output());
      });
    }
  }
}

test('AM-WIDTH: пустой корень показывает нули без выдуманных кандидатов', linux, async (t) => {
  const fixture = await storageFixture(t);
  const before = await treeSnapshot(fixture.artifacts);
  const session = await openTopics(t, fixture, 'ru_RU.UTF-8');

  await step(session, down + '\r', /Выбрано 0 · можно освободить 0 байт/u);
  assert.doesNotMatch(session.output(), deletion);

  const result = await exitMenus(session);

  assert.equal(result.code, 0);
  assertRestored(result, session.output());
  assert.deepEqual(await treeSnapshot(fixture.artifacts), before);
});

test('AM-WIDTH: ошибка просмотра блокирует удаление в меню и возвращает ошибку команды',
  linux, async (t) => {
    const fixture = await storageFixture(t);
    const { artifacts, invoke, calls } = fixture;

    await rmdir(artifacts);
    await writeFile(artifacts, 'private sentinel');

    const session = await openTopics(t, fixture, 'ru_RU.UTF-8');
    const before = session.output().length;

    await step(session, down + '\r', resume);
    assert.match(session.output().slice(before), /ошиб|папк|недоступ|полностью/iu);
    assert.doesNotMatch(session.output().slice(before), deletion);

    const result = await exitMenus(session);

    assertRestored(result, session.output());
    assert.notEqual((await invoke()).code, 0);
    assert.ok(!calls.some((url) => url.endsWith('/cleanups')));
    assert.equal(await readFile(artifacts, 'utf8'), 'private sentinel');
  });

const release = signedIndex({
  payload: {
    platform: {
      os: 'linux',
      arch: process.arch,
      glibc: '2.28',
    },
  },
});

/**
 * Только тестовая сборка доверяет одноразовому ключу описи фикстуры.
 * Правила проверки квитанции и подписи выполняет обычный код установленного ctl.
 */
async function registeredBinary(home: string, initial: string, root: string) {
  const installationId = randomUUID();
  const generation = 'generations/' + release.identity.version;
  const receipt = {
    format: 1,
    installationId,
    uid: process.getuid!(),
    root,
    mode: 'local',
    channel: 'release',
    dataHome: path.join(home, '.grigdesk'),
    userData: path.join(home, 'desktop-data'),
  };
  const current = {
    format: 1,
    installationId,
    desktop: generation + '/desktop',
    server: generation + '/server',
  };
  const trust = createPublicKey(release.publicKeyPem).export({ format: 'der', type: 'spki' });
  const symbol = 'grigdesk.local/tools/utilities/internal/installation.releaseKeyBase64';

  for (const component of [current.desktop, current.server]) {
    await mkdir(path.join(initial, component), { recursive: true, mode: 0o700 });
  }

  for (const [file, value] of Object.entries({
    'installation.json': receipt,
    'current.json': current,
    [generation + '/release.json']: release.envelope,
  })) {
    await writeFile(path.join(initial, file), JSON.stringify(value), { mode: 0o600 });
  }

  return buildTestGo('ctl-test-installation', [
    'build', '-trimpath', '-ldflags', '-X ' + symbol + '=' + trust.toString('base64'),
  ], './utilities/ctl/cmd/ctl');
}

/**
 * После перемещения каталога доступна только фактическая поставка ctl.
 * Путь до checkout убран, а процесс запущен с рабочим каталогом вне установки.
 */
async function packagedFixture(t: TestContext, kind: string, locale: string) {
  const { box, artifacts, env } = await storageFixture(t);
  const initial = path.join(box.home, 'initial-runtime');
  const moved = path.join(box.home, 'moved-runtime');
  const relative = 'bin/grigdesk-ctl';
  const environment: NodeJS.ProcessEnv = {
    ...box.environment,
    ...env,
    LC_ALL: locale,
    TERM: 'dumb',
  };

  delete environment.GRIGDESK_CTL_CHECKOUT_ROOT;
  await mkdir(path.join(initial, 'bin'), { recursive: true, mode: 0o700 });

  if (kind === 'portable') {
    const contents = JSON.stringify({ format: 1, kind });

    await writeFile(path.join(initial, 'bin/bundle.json'), contents, { mode: 0o644 });
  } else if (kind === 'release') {
    await writeFile(path.join(initial, 'release.json'), '{}', { mode: 0o644 });
  }

  const command = kind === 'installed' ? await registeredBinary(box.home, initial, moved) : box.argv()[0];

  assert.ok(command);
  await copyFile(command, path.join(initial, relative));
  await rename(initial, moved);

  return {
    artifacts,
    environment,
    entry: path.join(moved, relative),
  };
}

for (const kind of ['portable', 'release', 'installed']) {
  for (const locale of ['ru_RU.UTF-8', 'en_US.UTF-8']) {
    test(`AM-PACKAGED: ${kind}/${locale}, перенос ctl и меню группы разработчика`, linux, async (t) => {
      const { artifacts, environment, entry } = await packagedFixture(t, kind, locale);
      const old = await oldTree(artifacts, 'old', 4096);
      const size = await allocated(old);
      const before = await treeSnapshot(artifacts);
      const session = startPty(t, {
        argv: [entry],
        env: environment,
        cwd: '/',
        rows: 40,
      });

      await session.wait(menuTitle);
      await session.wait(cleanupTitle);

      const { t: translate } = cliTranslator(environment);
      const output = session.output();

      assert.ok(output.indexOf(translate('menuGroups.developer')) >= 0);
      assert.ok(output.indexOf(translate('menuGroups.developer'))
        < output.indexOf(translate('artifactsCleanup')));
      assert.doesNotMatch(output, /Сборка|Разработка|Development|Build ›/iu);
      await step(session, up.repeat(2) + '\r', topics);
      await step(session, down + '\r', emptySelection);
      await step(session, '\r', selected);
      await step(session, 'v', choice);

      const result = await exitMenus(session);

      assert.equal(result.code, 0);
      assertRestored(result, session.output());

      const child = spawn(entry, ['artifacts-cleanup', '--dry-run', '--json'], {
        cwd: '/',
        env: environment,
      });
      const command = await completed(child);

      assert.equal(command.code, 0, command.stderr);

      const report = JSON.parse(command.stdout);

      assert.equal(report.format, 2);
      assert.equal(report.wouldDeleteBytes, size);
      assert.doesNotMatch(command.stdout, /\x1b/u);
      assert.deepEqual(await treeSnapshot(artifacts), before);
    });
  }
}
