import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';

import { buildMinimaxLaunch } from '../../server/src/lib/minimax/launch.ts';
import { findMinimaxCredentialFile } from '../../server/src/lib/minimax/credentials.ts';
import {
  MINIMAX_COMMANDS,
  MINIMAX_EFFORT_HINTS,
  MINIMAX_MODELS,
  minimaxModelContext,
  minimaxSeedModels,
  minimaxSupportsEffort,
  resolveMinimaxModelOption,
} from '../../server/src/lib/minimax/profile.ts';

const AVAILABLE = [
  { modelId: 'minimax_oauth/MiniMax-M4', name: 'M4' },
  { modelId: 'minimax_oauth/MiniMax-M3#thinking', name: 'M3 · thinking' },
  { modelId: 'minimax_oauth/MiniMax-M3#none-thinking', name: 'M3 · none-thinking' },
];

test('профиль: закреплённый каталог отдаёт три модели с окном, выводом и усилиями', () => {
  const models = minimaxSeedModels();

  assert.deepEqual(models.map((model) => model.id), [
    'MiniMax-M4',
    'MiniMax-M3.1-Flash',
    'MiniMax-M3',
  ]);
  assert.deepEqual(models[0], {
    id: 'MiniMax-M4',
    family: 'MiniMax-M4',
    name: 'M4',
    context: 400_000,
    maxOutput: 128_000,
    tier: 100,
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  });
  assert.deepEqual(models[2]?.efforts, []);
});

test('профиль: вариант модели выбирается по списку сессии — точный, затем thinking', () => {
  assert.equal(resolveMinimaxModelOption(AVAILABLE, 'MiniMax-M4'), 'minimax_oauth/MiniMax-M4');
  assert.equal(
    resolveMinimaxModelOption(AVAILABLE, 'MiniMax-M3'),
    'minimax_oauth/MiniMax-M3#thinking',
  );

  // Списка нет — остаётся базовое имя: сессия сама ответит отказом, если модели нет.
  assert.equal(resolveMinimaxModelOption(undefined, 'MiniMax-M3'), 'minimax_oauth/MiniMax-M3');
  assert.equal(resolveMinimaxModelOption([], 'MiniMax-M3'), 'minimax_oauth/MiniMax-M3');
});

test('профиль: усилия и подсказки согласованы с каталогом', () => {
  assert.equal(minimaxSupportsEffort('MiniMax-M4', 'high'), true);
  assert.equal(minimaxSupportsEffort('MiniMax-M4', 'default'), false);
  assert.equal(minimaxSupportsEffort('MiniMax-M3', 'high'), false);
  assert.equal(minimaxSupportsEffort('MiniMax-M4', undefined), false);
  assert.equal(minimaxModelContext('MiniMax-M3'), 512_000);
  assert.equal(minimaxModelContext('unknown'), 0);
  assert.deepEqual(Object.keys(MINIMAX_EFFORT_HINTS), [...MINIMAX_MODELS[0]!.efforts]);

  for (const hint of Object.values(MINIMAX_EFFORT_HINTS)) {
    assert.equal(hint.includes('делегирован'), false);
  }
});

test('профиль: команды ACP локальные и запускаются обычным ходом', () => {
  assert.deepEqual(MINIMAX_COMMANDS.map((command) => command.cmd), [
    '/status',
    '/usage',
    '/context',
    '/doctor',
    '/mcp',
  ]);
  assert.equal(MINIMAX_COMMANDS.every((command) => command.run === 'prompt'), true);
});

// Временный дом для проверок входа и запуска; удаляется вместе с тестом.
async function home(t: TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'grigdesk-minimax-home-'));

  t.after(() => fs.rm(root, { recursive: true, force: true }));

  return root;
}

test('вход: auth.json находится в служебных подкаталогах auth без чтения содержимого', async (t) => {
  const root = await home(t);
  const nested = path.join(root, 'auth', 'prod', 'global', 'ns');

  assert.equal(await findMinimaxCredentialFile(root), null);
  await fs.mkdir(nested, { recursive: true });
  assert.equal(await findMinimaxCredentialFile(root), null);
  await fs.writeFile(path.join(nested, 'auth.json'), 'не читать');

  assert.equal(await findMinimaxCredentialFile(root), path.join(nested, 'auth.json'));
});

test('вход: ссылка вместо файла входа не считается', async (t) => {
  const root = await home(t);
  const elsewhere = await home(t);
  const real = path.join(elsewhere, 'auth.json');

  await fs.writeFile(real, 'не читать');
  await fs.mkdir(path.join(root, 'auth'), { recursive: true });
  await fs.symlink(real, path.join(root, 'auth', 'auth.json'));

  assert.equal(await findMinimaxCredentialFile(root), null);
});

test('запуск: mcode acp получает data dir и папку, кривые входы закрывают ход', async (t) => {
  const root = await home(t);
  const cwd = path.join(root, 'workspace');
  const config = {
    minimaxBin: 'mcode',
    minimaxHome: path.join(root, '.minimax'),
  };

  await fs.mkdir(cwd);

  const launch = await buildMinimaxLaunch({
    config,
    cwd,
    env: { PATH: '/usr/bin' },
  });

  assert.deepEqual(
    {
      command: launch.command,
      args: launch.args,
      cwdReal: launch.cwdReal,
    },
    {
      command: 'mcode',
      args: ['acp'],
      cwdReal: await fs.realpath(cwd),
    },
  );
  assert.deepEqual(launch.env, {
    PATH: '/usr/bin',
    MINIMAX_DATA_DIR: path.join(root, '.minimax'),
  });
  await assert.rejects(
    () => buildMinimaxLaunch({ config: { ...config, minimaxBin: '' }, cwd }),
    { code: 'minimax_bin_invalid' },
  );
  await assert.rejects(
    () => buildMinimaxLaunch({ config: { ...config, minimaxHome: '' }, cwd }),
    { code: 'minimax_home_invalid' },
  );
  await assert.rejects(
    () => buildMinimaxLaunch({ config, cwd: path.join(root, 'missing') }),
    { code: 'minimax_cwd_invalid' },
  );
});
