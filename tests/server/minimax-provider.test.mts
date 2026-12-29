import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';

import enCore from '../../shared/i18n/assets/locales/en/core.json' with { type: 'json' };
import ruCore from '../../shared/i18n/assets/locales/ru/core.json' with { type: 'json' };
import ruSettings from '../../shared/i18n/assets/locales/ru/settings.json' with { type: 'json' };
import minimax from '../../server/src/lib/executors/minimax.ts';
import { getExecutor, getProviderAdapters } from '../../server/src/lib/executors/index.ts';

test('MiniMax виден и в setup-, и в runtime-реестре чатов', async () => {
  const registered = (await getProviderAdapters()).get('minimax');

  assert.equal(registered?.id, minimax.id);
  assert.equal(typeof registered?.run, 'function');
  assert.equal(await getExecutor('minimax'), registered);
});

test('MiniMax setup-карточка проверяет CLI и вход без чтения credentials', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'grigdesk-minimax-provider-'));
  const bin = path.join(root, 'mcode');
  const minimaxHome = path.join(root, '.minimax');
  const config = {
    minimaxBin: bin,
    minimaxHome,
  };

  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(bin, '#!/bin/sh\nprintf "0.8.8\\n"\n', { mode: 0o755 });
  assert.deepEqual(await minimax.probe(config), { ok: true, version: '0.8.8' });
  assert.deepEqual(await minimax.auth(config), {
    mode: 'none',
    label: 'не авторизован (mcode login)',
    available: false,
  });

  await fs.mkdir(path.join(minimaxHome, 'auth', 'prod', 'global', 'ns'), { recursive: true });
  await fs.writeFile(path.join(minimaxHome, 'auth', 'prod', 'global', 'ns', 'auth.json'), 'секрет');

  assert.deepEqual(await minimax.auth(config), {
    mode: 'cli',
    label: 'CLI хоста (mcode login)',
    available: true,
  });
});

test('MiniMax после выхода не считает оставшийся auth.json признаком входа', async (t) => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'grigdesk-minimax-auth-'));
  const config = { minimaxHome: home, minimaxBin: 'mcode' };
  const auth = path.join(home, 'auth', 'prod', 'en', 'mcode-public');
  const state = path.join(auth, 'auth-state.json');

  t.after(() => fs.rm(home, { recursive: true, force: true }));
  await fs.mkdir(auth, { recursive: true });
  await fs.writeFile(path.join(auth, 'auth.json'), '{}', { mode: 0o000 });

  for (const status of ['authenticated', 'refreshing', 'anonymous', 'expired', 'unknown']) {
    await fs.writeFile(state, JSON.stringify({ status }));
    assert.equal((await minimax.auth(config)).available, ['authenticated', 'refreshing'].includes(status));
  }

  await fs.writeFile(state, '{');
  assert.equal((await minimax.auth(config)).available, false);
  await fs.unlink(state);
  await fs.writeFile(path.join(home, 'outside'), '{"status":"authenticated"}');
  await fs.symlink(path.join(home, 'outside'), state);
  assert.equal((await minimax.auth(config)).available, false);

  const second = path.join(home, 'auth', 'prod', 'zh', 'mcode-public');

  await fs.mkdir(second, { recursive: true });
  await fs.writeFile(path.join(second, 'auth.json'), '{}');
  await fs.writeFile(path.join(second, 'auth-state.json'), '{"status":"authenticated"}');
  assert.equal((await minimax.auth(config)).available, true);
});

test('MiniMax переводит названия и подсказки всех режимов прав', async () => {
  const modes = await minimax.modes();

  for (const mode of modes) {
    for (const field of ['label', 'hint'] as const) {
      const key = mode[`${field}Key` as const];

      assert.match(key, /^core\./u);

      const id = key.slice('core.'.length) as keyof typeof ruCore;

      assert.equal(ruCore[id], mode[field]);
      assert.ok(enCore[id]);
      assert.notEqual(enCore[id], mode[field]);
    }
  }
});

test('MiniMax объявляет транспорт рабочих инструментов, уточнения и каталог', async () => {
  const modes = await minimax.modes() as Array<{ id: string }>;
  const models = minimax.seedModels() as Array<{ id: string }>;
  const commands = minimax.commands() as unknown[];

  assert.equal(minimax.type, 'universal');
  assert.equal(minimax.workToolsTransport, 'mcp');
  assert.deepEqual(minimax.inTurnInput, {
    protocol: 1,
    text: true,
    confirmation: 'forwarded',
  });
  assert.deepEqual(minimax.workdir({}), {
    switch: 'reseed',
    roots: 'single',
  });
  assert.deepEqual(minimax.compaction, { kind: 'summary' });
  assert.equal(minimax.retryContract, 'pre_prompt_only');
  assert.deepEqual(modes.map((mode) => mode.id), ['default', 'auto', 'plan', 'yolo']);
  assert.deepEqual(models.map((model) => model.id), [
    'MiniMax-M4',
    'MiniMax-M3.1-Flash',
    'MiniMax-M3',
  ]);
  assert.equal(commands.length, 5);
  assert.equal(minimax.modelFamily({ id: 'MiniMax-M3' }), 'MiniMax-M3');
});

test('MiniMax: установка, вход и опись внешнего CLI', () => {
  if (process.platform === 'darwin' || process.platform === 'win32') {
    const suffix = process.platform === 'win32' ? '.cmd' : '';

    assert.equal(minimax.installation, undefined);
    assert.equal(minimax.install, 'npm' + suffix + ' install -g @minimax-ai/code@0.9.3'
      + ' --include=optional "--allow-scripts=@minimax-ai/code,better-sqlite3"');
    assert.equal(minimax.login, 'mcode' + suffix + ' login --region global');

    return;
  }

  assert.ok(minimax.installation);

  const installer = 'curl -fsSL https://filecdn.minimax.chat/public/install.sh | bash';
  const installation = minimax.installation(
    { minimaxBin: 'mcode' },
    { npm: 'npm' },
  );
  const fallback = minimax.installation({ minimaxBin: 'mcode' });

  assert.equal(minimax.install, installer);
  assert.equal(minimax.login, 'mcode login --region global');
  assert.deepEqual(minimax.externalCli({ minimaxBin: 'mcode' }, '/home/user'), {
    packageId: '@minimax-ai/code',
    binName: 'mcode',
    verifySqlite: true,
    configKey: 'minimaxBin',
    envKey: 'GRIGDESK_MINIMAX_BIN',
  });
  assert.equal(installation.install.npmBinding?.packageId, '@minimax-ai/code');
  assert.equal(installation.install.command, 'npm i -g @minimax-ai/code@latest');
  assert.equal(installation.loginCommand, 'mcode login --region global');
  assert.deepEqual(installation.loginArgs, ['login', '--region', 'global']);
  assert.equal(fallback.install.command, installer);
});

test('MiniMax: запрет прямого SSH держится на мосту разрешений и задаётся настройкой', () => {
  const settings = minimax.settings() as Array<{
    id: string;
    kind: string;
    value: boolean;
  }>;

  assert.equal(minimax.directSshPolicy().enforcement, 'command-hook');
  assert.deepEqual(
    settings.map((setting) => [setting.id, setting.kind, setting.value]),
    [['blockDirectSsh', 'toggle', true]],
  );
  assert.equal(minimax.sessionBinding.securityProfile(), 'minimax-host-acp-v1');
  assert.equal(minimax.sessionBinding.authProfileId(), 'minimax-code-oauth');
});

// Под учётной записью root право чтения не отбирается: тест различает реализации
// только под обычным пользователем, но содержимое файла не читается в любом случае.
test('MiniMax: нечитаемый файл входа всё равно значит «авторизован»', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'grigdesk-minimax-provider-'));
  const bin = path.join(root, 'mcode');
  const minimaxHome = path.join(root, '.minimax');
  const auth = path.join(minimaxHome, 'auth', 'prod', 'global', 'ns');

  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(bin, '#!/bin/sh\nprintf "0.8.8\\n"\n', { mode: 0o755 });
  await fs.mkdir(auth, { recursive: true });
  await fs.writeFile(path.join(auth, 'auth.json'), 'секрет', { mode: 0o000 });

  assert.deepEqual(await minimax.auth({ minimaxBin: bin, minimaxHome }), {
    mode: 'cli',
    label: 'CLI хоста (mcode login)',
    available: true,
  });
});

test('MiniMax: заметки политики и тумблера есть в русском каталоге переводов', () => {
  const notes = Object.values(ruSettings.builtinProviderText.minimax);
  const policy = minimax.directSshPolicy() as { note?: string };
  const settings = minimax.settings() as Array<{ note?: string }>;

  assert.ok(notes.includes(String(policy.note)));
  assert.ok(notes.includes(String(settings[0]?.note)));
});
