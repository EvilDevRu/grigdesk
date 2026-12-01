import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  normalizeChatWorkdir,
  normalizeRecentWorkdirs,
  sameChatWorkdir,
} from '../../shared/chat/chatWorkdir.ts';
import { resolveChatWorkdir, validateWorkdirPath } from '../../server/src/lib/chat/workdir.ts';

/**
 * Каждый сценарий работает в отдельных реальных каталогах.
 * Профиль фабрики не читается: проект задаётся только паспортом теста.
 */
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'chat-workdir-'));
  const first = path.join(root, 'first');
  const second = path.join(root, 'second');

  await fs.mkdir(first);
  await fs.mkdir(second);
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  return {
    root,
    first,
    second,
    input: {
      config: { rootDir: root, profilesDir: path.join(root, 'profiles') },
      prefs: {
        read: () => ({
          projects: {
            sample: {
              repos: [{ key: 'a', dir: first }, { key: 'b', dir: second }],
              defaultRepoKey: 'b',
            }
          }
        })
      },
      provider: 'test',
      caps: { switch: 'reseed', roots: 'single' },
      factoryState: { readEnv: async () => ({ WORKSPACE_MODE: 'isolated' }) },
      trustedProject: async () => null,
    },
  };
}

test('форма выбора строгая, отсутствие поля отдельно от повреждения', () => {
  assert.deepEqual(normalizeChatWorkdir(undefined), { kind: 'grigdesk' });
  assert.equal(normalizeChatWorkdir({ kind: 'path', path: 'relative' }), null);
  assert.equal(normalizeChatWorkdir({ kind: 'grigdesk', path: '/tmp' }), null);
  assert.ok(sameChatWorkdir(undefined, { kind: 'grigdesk' }));
});

test('проект: default, явный ключ, single без расширения до общего предка', async (t) => {
  const f = await fixture(t);
  const result = await resolveChatWorkdir({
    ...f.input,
    workdir: {
      kind: 'project',
      projectId: 'sample',
      repoKey: null
    },
  });

  assert.equal(result.cwd, f.second);
  assert.deepEqual(result.extraDirs, [f.first]);
  assert.equal(result.copies.length, 2);
  assert.match(result.warnings.join(' '), /разрешен/u);
  await assert.rejects(resolveChatWorkdir({
    ...f.input,
    workdir: {
      kind: 'project',
      projectId: 'sample',
      repoKey: 'gone'
    },
  }), { code: 'workdir_unknown_repo' });
});

test('realpath блокирует корень/home и сохраняет один физический каталог', async (t) => {
  const f = await fixture(t);
  const alias = path.join(f.root, 'alias');

  await fs.symlink(f.first, alias);
  assert.equal(await validateWorkdirPath(alias), f.first);
  await assert.rejects(validateWorkdirPath('/'), { code: 'bad_workdir' });
  await assert.rejects(validateWorkdirPath(os.homedir()), { code: 'bad_workdir' });
  await assert.rejects(validateWorkdirPath(path.join(f.root, 'gone')), { code: 'workdir_missing' });
  assert.equal(await validateWorkdirPath(os.homedir(), { allowHome: true }), await fs.realpath(os.homedir()));
  await assert.rejects(validateWorkdirPath('/', { allowHome: true }), { code: 'bad_workdir' });
});

test('«Без проекта» разрешает домашнюю папку, ручной путь к home по-прежнему запрещён', async (t) => {
  const f = await fixture(t);
  const home = await fs.realpath(os.homedir());
  const builtIn = await resolveChatWorkdir({ ...f.input, workdir: { kind: 'grigdesk' } });

  assert.equal(builtIn.cwd, home);
  assert.equal(builtIn.source, 'grigdesk');
  assert.deepEqual(builtIn.copies, [{ key: 'grigdesk', path: home }]);
  assert.equal((await resolveChatWorkdir({ ...f.input })).cwd, home, 'старый чат без поля тоже home');
  await assert.rejects(resolveChatWorkdir({
    ...f.input,
    workdir: { kind: 'path', path: os.homedir() },
  }), { code: 'bad_workdir' });
});

test('задача без доверенного проекта возвращает выбранную папку; битый env не маскируется', async (t) => {
  const f = await fixture(t);
  const input = {
    ...f.input,
    taskId: '12',
    workdir: {
      kind: 'path',
      path: f.first
    }
  };

  assert.equal((await resolveChatWorkdir(input)).cwd, f.first);
  assert.equal((await resolveChatWorkdir({
    ...input, factoryState: { readEnv: async () => ({}) },
  })).cwd, f.first, 'отсутствующий стенд оставляет выбранную папку');
  await assert.rejects(resolveChatWorkdir({
    ...input,
    factoryState: { readEnv: async () => ({ REPO_COUNT: '1' }) },
  }), { code: 'invalid_sandbox_env' });
});

test('старый snapshot не откатывает выбор и память; omission сохраняет папку', async (t) => {
  const f = await fixture(t);
  const { ChatHistoryStore } = await import('../../server/src/lib/chat/historyStore.ts');
  const history = new ChatHistoryStore({ chatsDir: path.join(f.root, 'chats') });
  const initial = {
    id: 'chat',
    messages: [{
      role: 'user',
      text: 'Начали'
    }],
    createdAt: Date.now()
  };

  await history.saveOne(initial);
  await history.patchExecution('chat', () => ({
    workdir: { kind: 'path', path: f.first },
    taskId: '12',
    sessionId: null,
    workdirState: { epoch: 1, seed: 'Память' },
  }));
  await history.saveOne({
    ...initial,
    sessionId: 'old',
    taskId: null,
    updatedAt: Date.now() + 1000
  });

  const saved = await history.readOne('chat');

  assert.equal(saved.workdir.path, f.first);
  assert.equal(saved.taskId, '12');
  assert.equal(saved.sessionId, null);
  assert.equal(saved.workdirState.seed, 'Память');
  await assert.rejects(history.saveOne({ ...saved, workdir: { kind: 'grigdesk' } }), {
    code: 'workdir_change_required',
  });
});

test('мета старого полного PUT сохраняет defWorkdir и ограничивает recents восемью', async (t) => {
  const f = await fixture(t);
  const { ChatHistoryStore } = await import('../../server/src/lib/chat/historyStore.ts');
  const history = new ChatHistoryStore({ chatsDir: path.join(f.root, 'chats') });
  const selected = { kind: 'path', path: f.first };

  await history.saveMeta({
    defWorkdir: selected,
    recentWorkdirs: [selected, selected, ...Array.from({ length: 12 }, (_, index) => ({
      kind: 'path', path: `/workspace/${index}`,
    }))],
  });
  await history.save({
    sessions: [],
    archived: [],
    defMode: 'auto'
  });

  const read = await history.read();

  assert.deepEqual(read.defWorkdir, selected);
  assert.equal(read.recentWorkdirs.length, 8);
  assert.deepEqual(read.recentWorkdirs[0], selected);
});

test('несколько repo keys одного realpath сохраняются в описании без повторов roots', async (t) => {
  const f = await fixture(t);
  const input = {
    ...f.input,
    workdir: {
      kind: 'project',
      projectId: 'sample',
      repoKey: null
    },
    prefs: {
      read: () => ({
        projects: {
          sample: {
            repos: [
              { key: 'a', dir: f.first },
              { key: 'alias', dir: f.first },
              { key: 'b', dir: f.second },
            ],
          }
        }
      })
    },
  };
  const result = await resolveChatWorkdir(input);

  assert.equal(result.cwd, f.first);
  assert.deepEqual(result.extraDirs, [f.second]);
  assert.deepEqual(result.copies.map((entry) => entry.key), ['a', 'alias', 'b']);
});

test('DeepSeek multi-roots: настройка extras выключена — предупреждение есть, включена — нет', async (t) => {
  const f = await fixture(t);
  const { default: deepseek } = await import('../../server/src/lib/executors/deepseek.ts');
  const workdir = {
    kind: 'project',
    projectId: 'sample',
    repoKey: null,
  };

  // Адаптер обязан объявлять multi-roots: правку limits держит настройка, а не capability.
  assert.equal(deepseek.workdir.roots, 'multi');
  // Настройка по умолчанию выключена — extras не разрешены, как у DeepSeek до правки.
  assert.equal(deepseek.writeAdditionalFolders({}), false);

  const off = await resolveChatWorkdir({
    ...f.input,
    caps: deepseek.workdir,
    writableExtras: deepseek.writeAdditionalFolders({}),
    workdir,
  });

  assert.deepEqual(off.extraDirs, [f.first]);
  assert.match(off.warnings.join(' '), /только в основной папке/u);

  const on = await resolveChatWorkdir({
    ...f.input,
    caps: deepseek.workdir,
    writableExtras: deepseek.writeAdditionalFolders({ writeAdditionalFolders: true }),
    workdir,
  });

  assert.deepEqual(on.extraDirs, [f.first]);
  assert.deepEqual(on.warnings, []);
});

test('адаптер без права extras: прежнее поведение multi-roots и single-root', async (t) => {
  const f = await fixture(t);
  const workdir = {
    kind: 'project',
    projectId: 'sample',
    repoKey: null,
  };
  const multi = await resolveChatWorkdir({
    ...f.input,
    caps: { switch: 'reseed', roots: 'multi' },
    workdir,
  });

  assert.deepEqual(multi.warnings, [], 'прошлое поведение multi-roots сохранено');

  const single = await resolveChatWorkdir({
    ...f.input,
    caps: { switch: 'reseed', roots: 'single' },
    workdir,
  });

  assert.match(single.warnings.join(' '), /только в основной папке/u);
});

test('старое значение рабочей папки больше не читается как grigdesk', () => {
  assert.equal(normalizeChatWorkdir({ kind: 'cockpit' }), null);
});
