import assert from 'node:assert/strict';
import { cpSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { readWindow } from '../../tests/fixtures/legacy-ctl/cli/window.ts';
import { createSandbox } from './helpers/sandbox.mts';

test('PB-CTL-OPEN: portable open без descriptor не вызывает службу и не навязывает origin', async (t) => {
  const box = await createSandbox(t);

  box.installWindow();
  renameSync(path.join(box.root, 'bin/qt-client/grigdesk-qt'), path.join(box.root, 'GrigDesk'));
  mkdirSync(path.join(box.root, 'shared/node'), { recursive: true });

  // Копируется общая Node-область: будущий layout helper доступен и в синтетической копии CLI.
  cpSync(new URL('../../shared/node/', import.meta.url), path.join(box.root, 'shared/node'), {
    recursive: true,
  });
  writeFileSync(path.join(box.root, 'bin/bundle.json'), JSON.stringify({
    format: 1,
    kind: 'portable',
    version: '0.1.0',
    commit: 'a'.repeat(40),
    dirty: false,
    files: [],
  }));

  const result = await box.run(['open']);

  assert.equal(result.code, 0, result.stderr);
  await box.waitFor(() => box.calls().some((call) => call.startsWith('app-argc ')));
  assert.ok(box.calls().includes('app-argc 0'), box.calls().join('\n'));
  assert.ok(!box.calls().some((call) => call.startsWith('systemctl ')), box.calls().join('\n'));
  assert.deepEqual(box.requests(), []);
  assert.equal(await readWindow(box.root, box.environment), 'closed');
});

test('CO-4 с descriptor: окно запущено, systemctl не вызывался, HTTP-запросов нет', async (t) => {
  const box = await createSandbox(t, { go: true });

  box.installWindow();
  box.installRuntime();
  await box.serve('grigdesk');

  const result = await box.run(['open']);

  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /Qt-клиент открывается|Opening the Qt client/u);
  await box.waitFor(() => box.calls().some((call) => call.startsWith('app ')));
  assert.ok(!box.calls().some((call) => call.startsWith('systemctl ')), box.calls().join('\n'));
  assert.deepEqual(box.requests(), []);

});

test('CO-5 локальный порт, только путь ключа из .env', async (t) => {
  const box = await createSandbox(t, { go: true });

  box.installWindow();
  writeFileSync(path.join(box.home, '.grigdesk/.env'), [
    `GRIGDESK_PORT=${box.port}`,
    'GRIGDESK_WINDOW_KEY_PATH=/run/test/key',
    'SECRET_TOKEN=s3cret',
  ].join('\n'));

  const result = await box.run(['open']);

  assert.equal(result.code, 0, result.stderr);
  await box.waitFor(() => box.calls().some((call) => call.startsWith('app-secret ')));
  assert.ok(box.calls().includes(`app --local ${box.port}`));
  assert.ok(box.calls().includes('app-argc 2'));
  assert.ok(box.calls().includes('app-key /run/test/key'));
  assert.ok(box.calls().includes('app-secret '));
});

test('CO-6 выбором источника и запуском сервера управляет сам клиент', async (t) => {
  for (const action of ['open', 'open-qt']) {
    const box = await createSandbox(t, { go: true });

    box.installWindow();

    const result = await box.run([action]);

    assert.equal(result.code, 0, result.stderr);
    await box.waitFor(() => box.calls().includes(`app --local ${box.port}`));
    assert.deepEqual(box.requests(), []);
    assert.ok(!box.calls().some((call) => call.startsWith('systemctl ')));
  }
});

test('CO-7 отсутствие бинарника, библиотеки или метки готовности исключает запуск', async (t) => {
  for (const file of ['grigdesk-qt', 'libgrigdesk_core.so', '.ctl-ready']) {
    const box = await createSandbox(t, { go: true });

    box.installWindow();
    rmSync(path.join(box.root, 'bin/qt-client', file));

    const result = await box.run(['open']);

    assert.equal(result.code, 1);
    assert.match(result.stderr, /grigdesk-ctl build qt/u);
    assert.deepEqual(box.calls(), []);
    assert.deepEqual(box.requests(), []);
  }
});

test('CO-8 без графического сеанса ctl не запускает клиент и службу', async (t) => {
  const box = await createSandbox(t, { go: true });

  box.installWindow();

  const result = await box.run(['open'], { DISPLAY: '', WAYLAND_DISPLAY: '' });

  assert.equal(result.code, 1);
  assert.match(result.stderr, /графическ|graphical session/iu);
  assert.deepEqual(box.calls(), []);
});

test('CO-9 сторож окна до эффектов, force разрешает', async (t) => {
  const box = await createSandbox(t, { go: true });

  box.installWindow();
  writeFileSync(path.join(box.home, 'cgroup'), '0::/user.slice/grigdesk-server.service');

  const refused = await box.run(['open']);

  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /ход агента/);
  assert.match(refused.stderr, /--force/);
  assert.deepEqual(box.calls(), []);
  assert.equal((await box.run(['open', '--force'])).code, 0);
  await box.waitFor(() => box.calls().some((call) => call.startsWith('app ')));
});

test('CO-9b ход агента из scope окна не открывает окно без force', async (t) => {
  const box = await createSandbox(t, { go: true });

  box.installWindow();
  writeFileSync(path.join(box.home, 'cgroup'), '0::/user.slice/app.slice/app-grigdesk-4242.scope');

  const refused = await box.run(['open']);

  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /ход агента/);
  assert.match(refused.stderr, /--force/);

  assert.deepEqual(box.calls(), []);
  assert.equal((await box.run(['open', '--force'])).code, 0);
  await box.waitFor(() => box.calls().some((call) => call.startsWith('app ')));
});
