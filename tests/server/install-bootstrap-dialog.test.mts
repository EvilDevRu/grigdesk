import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawn } from 'node:child_process';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { sign } from 'node:crypto';

import { canonicalJson } from '../../shared/lib/canonicalJson.ts';
import { sha256 } from '../../shared/node/hash.ts';
import { signedIndex } from '../helpers/releaseV2Fixture.mjs';
import { renderBootstrap, readBootstrap } from '../../tools/installBootstrap.mts';
import { startPty, assertRestored } from '../cli/helpers/pty.mts';

const repository = fileURLToPath(new URL('../../', import.meta.url));

/**
 * Фикстура собирает полный script из реального шаблона и каталогов проекта.
 * Helper заменён stub-ом, записывающим argv в $DIALOG_RECORD: сетевые проверки
 * целостности остаются настоящими, установка не выполняется.
 */
async function dialogBox(t: TestContext, platform?: 'linux-arm64', helperExit = 0) {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'install-dialog-'));
  const signer = signedIndex({ channel: 'release' });
  const record = path.join(temporary, 'argv');
  const helper = Buffer.from(['#!/bin/sh', 'for argument in "$@"; do',
    '  printf \'%s\\n\' "$argument" >> "$DIALOG_RECORD/argv"', 'done', `exit ${helperExit}`,
    ''].join('\n'));
  const compressed = gzipSync(helper);
  const indexBytes = Buffer.from(canonicalJson({
    format: 2,
    channel: signer.identity.channel,
    publishedAt: signer.envelope.payload.publishedAt,
    latest: signer.envelope,
  }));
  const base = indexBytes.length + compressed.length;
  const template = await fs.readFile(path.join(repository, 'tools/installBootstrap.sh'), 'utf8');
  const messages = {
    ru: JSON.parse(await fs.readFile(path.join(repository,
      'shared/i18n/assets/locales/ru/installer.json'), 'utf8')),
    en: JSON.parse(await fs.readFile(path.join(repository,
      'shared/i18n/assets/locales/en/installer.json'), 'utf8')),
  };
  const script = renderBootstrap({
    format: 1,
    ...(platform ? { platform } : {}),
    version: signer.identity.version,
    channel: 'release',
    origin: 'https://grigdesk.test',
    manifestDigest: signer.manifestDigest,
    indexSha256: sha256(indexBytes),
    indexSize: indexBytes.length,
    helperSha256: sha256(helper),
    helperSize: helper.length,
    compressedSha256: sha256(compressed),
    compressedSize: compressed.length,
    downloadBytes: {
      local: base + signer.envelope.payload.artifacts.desktop.size
        + signer.envelope.payload.artifacts.server.size,
      remote: base + signer.envelope.payload.artifacts.desktop.size,
      server: base + signer.envelope.payload.artifacts.server.size,
    },
  }, template, messages);
  const proof = `GrigDesk installer v1\n${sha256(Buffer.from(script, 'utf8'))}  grigdesk-install\n`
    + `${signer.manifestDigest}\n`;
  const files = path.join(temporary, 'files');

  await fs.writeFile(path.join(temporary, 'script'), script, { mode: 0o755 });
  await fs.mkdir(files, { mode: 0o700 });
  await fs.writeFile(path.join(files, 'release.json'), indexBytes, { mode: 0o644 });
  await fs.writeFile(path.join(files, 'grigdesk-maintenance.gz'), compressed);
  await fs.writeFile(path.join(files, 'grigdesk-install.sha256'), proof);
  await fs.writeFile(path.join(files, 'grigdesk-install.sig'),
    sign(null, Buffer.from(proof), signer.privateKey).toString('base64'));

  t.after(() => fs.rm(temporary, { recursive: true, force: true }));

  return {
    temporary,
    files,
    signer,
    script,
    record,
  };
}

function dialogEnvironment(box: Awaited<ReturnType<typeof dialogBox>>): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    HOME: box.temporary,
    LANG: 'C.UTF-8',
    DIALOG_RECORD: box.temporary,
  } as NodeJS.ProcessEnv;
}

for (const language of ['ru', 'en'] as const) {
  test(`DIALOG-REMOTE-${language}: режим, пути и подтверждение`, async (t) => {
    const box = await dialogBox(t);
    const session = startPty(t, {
      argv: ['sh', path.join(box.temporary, 'script'), '--lang', language,
        '--source-dir', path.join(box.temporary, 'files')],
      env: dialogEnvironment(box),
      cwd: box.temporary,
    });

    await session.wait(language === 'ru' ? /Режим: 1 — клиент Qt/u : /Mode: 1 — Qt client/u, 8000);
    session.write('2\r');
    await session.wait(language === 'ru' ? /Папка программы/u : /Program folder/u, 8000);
    session.write(path.join(box.temporary, 'program') + '\r');
    await session.wait(language === 'ru' ? /Папка данных/u : /Data folder/u, 8000);
    session.write(path.join(box.temporary, 'data') + '\r');
    await session.wait(language === 'ru' ? /Продолжить/u : /Continue/u, 8000);
    session.write('y\r');

    const result = await session.done;

    assert.equal(result.code, 0, session.output());

    const argv = (await fs.readFile(box.record, 'utf8')).split('\n').filter(Boolean);

    assert.equal(argv[0], 'install-online');
    assert.equal(argv[argv.indexOf('--mode') + 1], 'remote');
    assert.equal(argv[argv.indexOf('--root') + 1], path.join(box.temporary, 'program'));
    assert.equal(argv[argv.indexOf('--data-home') + 1], path.join(box.temporary, 'data'));
    assert.ok(!argv.includes('--yes'));

    const artifacts = process.env.GRIGDESK_ARTIFACTS_DIR;

    if (artifacts) {
      await fs.mkdir(artifacts, { recursive: true, mode: 0o700 });
      await fs.writeFile(path.join(artifacts, `installer-dialog-${language}.txt`), session.output());
    }
  });
}

// Проверяем повторный запуск с нестандартными папками и раздельным согласием
// на удаление данных. До подтверждения helper не должен даже запускаться.
for (const choice of ['cancel', 'typo', 'change', 'purge']) {
  test(`DIALOG-MANAGE-${choice}: действия для установленной копии`, async (t) => {
    const box = await dialogBox(t);
    const root = path.join(box.temporary, 'installed');
    const dataHome = path.join(box.temporary, 'server data');
    const userData = path.join(box.temporary, 'user data');
    const receipt = JSON.stringify({
      mode: 'remote',
      dataHome,
      userData,
    });

    await fs.mkdir(root);
    await fs.writeFile(path.join(root, 'installation.json'), receipt);

    const session = startPty(t, {
      argv: ['sh', path.join(box.temporary, 'script'), '--root', root,
        '--lang', 'ru', '--source-dir', box.files],
      env: dialogEnvironment(box),
      cwd: box.temporary,
    });

    await session.wait(/Выберите действие/u, 8000);
    assert.match(session.output(), /1\. Обновить[\s\S]+2\. Восстановить[\s\S]+3\. Изменить/u);
    assert.match(session.output(), /4\. Удалить.*сохранить данные[\s\S]+5\. Удалить.*вместе с данными/u);

    if (choice === 'cancel') {
      session.write('\r');
    } else {
      if (choice === 'change') {
        session.write('3\r');
        await session.wait(/Режим:/u, 8000);
        session.write('3\r');
      } else {
        session.write('5\r');
      }

      await session.wait(/Продолжить/u, 8000);
      assert.match(session.output(), /Установленные компоненты: Remote/u);
      assert.equal(session.output().includes(dataHome), choice === 'change');
      assert.ok(session.output().includes(userData));
      session.write('y\r');

      if (choice !== 'change') {
        await session.wait(/Введите DELETE/u, 8000);
        session.write(choice === 'typo' ? 'delete\r' : 'DELETE\r');
      }
    }

    assert.equal((await session.done).code, 0, session.output());

    if (choice === 'cancel' || choice === 'typo') {
      await assert.rejects(fs.stat(box.record), { code: 'ENOENT' });

      return;
    }

    const argv = (await fs.readFile(box.record, 'utf8')).split('\n');

    assert.equal(argv[argv.indexOf('--action') + 1], choice);
    assert.equal(argv[argv.indexOf('--mode') + 1], choice === 'change' ? 'server' : 'remote');
    assert.equal(argv[argv.indexOf('--expected-receipt-sha') + 1], sha256(Buffer.from(receipt)));
    assert.equal(argv.includes('--confirm-purge'), choice === 'purge');
  });
}

for (const consent of [false, true]) {
  test(`DIALOG-READY: отказ от подготовленного пакета, согласие ${consent}`, async (t) => {
    const box = await dialogBox(t);
    const root = path.join(box.temporary, 'installed');
    const job = JSON.stringify({ stage: 'ready', intent: null });
    const receipt = {
      mode: 'remote',
      dataHome: path.join(box.temporary, 'data'),
      userData: path.join(box.temporary, 'client'),
    };

    await fs.mkdir(path.join(root, 'update'), { recursive: true });
    await fs.writeFile(path.join(root, 'installation.json'), JSON.stringify(receipt));
    await fs.writeFile(path.join(root, 'update/job.json'), job);

    const session = startPty(t, {
      argv: ['sh', path.join(box.temporary, 'script'), '--root', root,
        '--lang', 'ru', '--source-dir', box.files, '--action', 'uninstall'],
      env: dialogEnvironment(box),
      cwd: box.temporary,
    });

    await session.wait(/Продолжить/u, 8000);
    session.write('y\r');
    await session.wait(/Подготовлено обновление/u, 8000);
    session.write(consent ? 'y\r' : '\r');
    assert.equal((await session.done).code, 0, session.output());

    if (consent) {
      const argv = (await fs.readFile(box.record, 'utf8')).split('\n');

      assert.equal(argv[argv.indexOf('--expected-ready-sha') + 1], sha256(Buffer.from(job)));
    } else {
      await assert.rejects(fs.stat(box.record), { code: 'ENOENT' });
    }
  });
}

test('DIALOG-CANCEL: явный отказ завершает код 0 без эффектов', async (t) => {
  const box = await dialogBox(t);
  const session = startPty(t, {
    argv: ['sh', path.join(box.temporary, 'script'), '--lang', 'ru',
      '--source-dir', path.join(box.temporary, 'files')],
    env: dialogEnvironment(box),
    cwd: box.temporary,
  });

  await session.wait(/Режим:/u, 8000);
  session.write('2\r');
  await session.wait(/Папка программы/u, 8000);
  session.write('\r');
  await session.wait(/Папка данных/u, 8000);
  session.write('\r');
  await session.wait(/Продолжить/u, 8000);
  session.write('n\r');

  const result = await session.done;

  assert.equal(result.code, 0);
  await assert.rejects(fs.stat(box.record), { code: 'ENOENT' });
});

// Установщик 0.2.0 записывал оба пути в одну строку current.json.
// До подтверждения перехода должны быть видны все установленные компоненты.
for (const [mode, versions] of [
  ['local', ['desktop 0.2.0', 'server 0.2.0']],
  ['remote', ['desktop 0.2.0']],
  ['server', ['server 0.2.0']],
] as const) {
  test(`DIALOG-MIGRATE-${mode}: версии компонентов до согласия на переход`, async (t) => {
    const box = await dialogBox(t);
    const root = path.join(box.temporary, 'program');
    const pointer = canonicalJson({
      format: 1,
      installationId: '37c0e0af-1675-4ae3-85b3-ba042560ea15',
      desktop: mode === 'server' ? null : 'generations/0.2.0/desktop',
      server: mode === 'remote' ? null : 'generations/0.2.0/server',
    }) + '\n';

    await fs.mkdir(root, { mode: 0o700 });
    await fs.writeFile(path.join(root, 'current.json'), pointer, { mode: 0o600 });

    const session = startPty(t, {
      argv: ['sh', path.join(box.temporary, 'script'), '--lang', 'en', '--mode', mode,
        '--source-dir', box.files, '--root', root, '--migrate-to-go'],
      env: dialogEnvironment(box),
      cwd: box.temporary,
    });

    await session.wait(/Program folder/u, 8000);
    session.write('\r');
    await session.wait(/Data folder/u, 8000);
    session.write('\r');
    await session.wait(/Continue\?/u, 8000);
    session.write('y\r');
    await session.wait(/Confirm the one-way switch/u, 8000);

    const shown = session.output().match(/^(?:desktop|server) \S+/gmu);

    session.write(mode === 'local' ? 'y\r' : 'n\r');

    const result = await session.done;

    assert.equal(result.code, 0, session.output());
    assert.deepEqual(shown, versions);

    if (mode === 'local') {
      const argv = (await fs.readFile(box.record, 'utf8')).split('\n');

      assert.ok(argv.includes('--migrate-to-go'));
      assert.equal(argv[argv.indexOf('--expected-current-sha') + 1], sha256(Buffer.from(pointer)));
    } else {
      await assert.rejects(fs.stat(box.record), { code: 'ENOENT' });
    }
  });
}

test('DIALOG-EOF: закрытие ввода даёт код 2 без эффектов', async (t) => {
  const box = await dialogBox(t);
  const session = startPty(t, {
    argv: ['sh', path.join(box.temporary, 'script'), '--lang', 'ru'],
    env: dialogEnvironment(box),
    cwd: box.temporary,
  });

  await session.wait(/Режим:/u, 8000);
  session.write('\x04');

  const result = await session.done;

  assert.equal(result.code, 2);
  await assert.rejects(fs.stat(box.record), { code: 'ENOENT' });
});

test('DIALOG-BAD-MODE: неизвестный номер режима даёт код 2', async (t) => {
  const box = await dialogBox(t);
  const session = startPty(t, {
    argv: ['sh', path.join(box.temporary, 'script'), '--lang', 'ru'],
    env: dialogEnvironment(box),
    cwd: box.temporary,
  });

  await session.wait(/Режим:/u, 8000);
  session.write('9\r');

  const result = await session.done;

  assert.equal(result.code, 2);
});

test('DIALOG-CTRL-C: прерывание даёт 130 и восстанавливает терминал', async (t) => {
  const box = await dialogBox(t);
  const session = startPty(t, {
    argv: ['sh', path.join(box.temporary, 'script'), '--lang', 'ru'],
    env: dialogEnvironment(box),
    cwd: box.temporary,
  });

  await session.wait(/Режим:/u, 8000);
  session.write('\x03');

  const result = await session.done;

  assert.equal(result.code, 130);
  assertRestored(result, session.output());
});

function completed(child: import('node:child_process').ChildProcess) {
  return new Promise<{
    code: number;
    stdout: string;
    stderr: string;
  }>((resolve) => {
    let stdout = '';
    let stderr = '';

    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk;
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk;
    });
    child.on('close', (code) => resolve({
      code: code ?? 1,
      stdout,
      stderr,
    }));
  });
}

test('DIALOG-FLAGS: все шесть публичных флагов путей проходят в helper без изменения', async (t) => {
  const box = await dialogBox(t);
  const root = path.join(box.temporary, 'program');
  const data = path.join(box.temporary, 'data');
  const user = path.join(box.temporary, 'user');
  const bin = path.join(box.temporary, 'bin');
  const apps = path.join(box.temporary, 'apps');
  const unit = path.join(box.temporary, 'units');

  const result = await completed(spawn('sh', [path.join(box.temporary, 'script'),
    '--yes', '--mode', 'remote', '--root', root, '--data-home', data, '--user-data', user,
    '--bin-dir', bin, '--applications-dir', apps, '--unit-dir', unit,
    '--source-dir', path.join(box.temporary, 'files')],
  { env: dialogEnvironment(box), cwd: box.temporary }));

  assert.equal(result.code, 0, result.stderr);

  const argv = (await fs.readFile(box.record, 'utf8')).split('\n').filter(Boolean);

  assert.equal(argv[argv.indexOf('--root') + 1], root);
  assert.equal(argv[argv.indexOf('--data-home') + 1], data);
  assert.equal(argv[argv.indexOf('--user-data') + 1], user);
  assert.equal(argv[argv.indexOf('--bin-dir') + 1], bin);
  assert.equal(argv[argv.indexOf('--applications-dir') + 1], apps);
  assert.equal(argv[argv.indexOf('--unit-dir') + 1], unit);
});

test('DIALOG-NO-TTY: без терминала и без --yes — код 2 до сети', async (t) => {
  const box = await dialogBox(t);

  const result = await completed(spawn('sh', [path.join(box.temporary, 'script')],
    { env: dialogEnvironment(box), cwd: box.temporary }));

  assert.equal(result.code, 2);
  assert.match(result.stderr, /terminal|--yes|Dialog/u);
  await assert.rejects(fs.stat(box.record), { code: 'ENOENT' });
});

test('DIALOG-QT-UPDATE: команда обновления пары предлагается только в local', async (t) => {
  const box = await dialogBox(t, undefined, 10);

  for (const mode of ['local', 'remote', 'server']) {
    const result = await completed(spawn('sh', [path.join(box.temporary, 'script'),
      '--yes', '--mode', mode, '--source-dir', path.join(box.temporary, 'files')], {
      env: dialogEnvironment(box),
      cwd: box.temporary,
    }));

    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout.includes('grigdesk --apply-update'), mode === 'local');
  }
});

test('DIALOG-QT-GLIBC: ограничение Qt не мешает серверной установке', async (t) => {
  const box = await dialogBox(t);
  const stub = path.join(box.temporary, 'stub-bin');

  await fs.mkdir(stub, { mode: 0o700 });
  await fs.writeFile(path.join(stub, 'getconf'), '#!/bin/sh\necho glibc 2.28\n', { mode: 0o700 });

  for (const mode of ['local', 'remote', 'server']) {
    const result = await completed(spawn('sh', [path.join(box.temporary, 'script'),
      '--yes', '--mode', mode, '--source-dir', path.join(box.temporary, 'files')], {
      env: { ...dialogEnvironment(box), PATH: `${stub}:${process.env.PATH}` },
      cwd: box.temporary,
    }));

    assert.equal(result.code, mode === 'server' ? 0 : 2, result.stderr);

    if (mode !== 'server') {
      assert.match(result.stderr, /Qt.*2\.34/u);
      await assert.rejects(fs.stat(box.record), { code: 'ENOENT' });
    }
  }
});

test('DIALOG-UNSUPPORTED-OS: чужая платформа отклоняется до загрузки helper', async (t) => {
  const box = await dialogBox(t);
  const stub = path.join(box.temporary, 'stub-bin');

  await fs.mkdir(stub, { mode: 0o700 });
  await fs.writeFile(path.join(stub, 'uname'), '#!/bin/sh\nprintf \'Darwin\\n\'\n',
    { mode: 0o700 });

  const result = await completed(spawn('sh', [path.join(box.temporary, 'script'),
    '--yes', '--mode', 'server', '--source-dir', path.join(box.temporary, 'files')],
  { env: { ...dialogEnvironment(box), PATH: `${stub}:${process.env.PATH}` },
    cwd: box.temporary }));

  assert.equal(result.code, 2);
  await assert.rejects(fs.stat(box.record), { code: 'ENOENT' });
});

// Проверяем решение самого shell до запуска программы установки.
// Вспомогательные команды представляют разные хосты при одинаковой описи.
for (const [machine, glibc, code] of [
  ['aarch64', '2.39', 0], ['aarch64', '2.38', 2], ['x86_64', '2.39', 2],
] as const) {
  test(`DIALOG-ARM64: ${machine} glibc ${glibc}`, async (t) => {
    const box = await dialogBox(t, 'linux-arm64');
    const stub = path.join(box.temporary, 'host');

    assert.equal(readBootstrap(box.script).platform, 'linux-arm64');
    assert.match(box.script, /release_path=releases\/linux-arm64/u);
    await fs.mkdir(stub, { mode: 0o700 });
    await fs.writeFile(path.join(stub, 'uname'),
      `#!/bin/sh\ncase "$1" in -m) echo ${machine} ;; -s) echo Linux ;; esac\n`, { mode: 0o700 });
    await fs.writeFile(path.join(stub, 'getconf'), `#!/bin/sh\necho 'glibc ${glibc}'\n`, { mode: 0o700 });

    const result = await completed(spawn('sh', [path.join(box.temporary, 'script'),
      '--yes', '--mode', 'remote', '--source-dir', box.files],
    { env: { ...dialogEnvironment(box), PATH: `${stub}:${process.env.PATH}` }, cwd: box.temporary }));

    assert.equal(result.code, code);
    assert.equal(await fs.stat(box.record).then(() => true, () => false), code === 0);
  });
}

test('DIALOG-TAMPER: повреждённый helper.gz отвергается до запуска helper', async (t) => {
  const box = await dialogBox(t);
  const file = path.join(box.temporary, 'files', 'grigdesk-maintenance.gz');
  const bytes = await fs.readFile(file);

  bytes.writeUInt8(bytes.readUInt8(bytes.length - 1) ^ 0xff, bytes.length - 1);
  await fs.writeFile(file, bytes);

  const result = await completed(spawn('sh', [path.join(box.temporary, 'script'),
    '--yes', '--mode', 'server', '--source-dir', path.join(box.temporary, 'files')],
  { env: dialogEnvironment(box), cwd: box.temporary }));

  assert.equal(result.code, 2);
  await assert.rejects(fs.stat(box.record), { code: 'ENOENT' });
});
