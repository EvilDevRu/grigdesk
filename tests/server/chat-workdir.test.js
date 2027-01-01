import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  normalizeChatWorkdir,
  normalizeRecentWorkdirs,
  sameChatWorkdir,
} from '../../shared/chat/chatWorkdir.ts';
import {
  newChatHome, prepareWindowsWorkspace, resolveChatWorkdir, validateWorkdirPath,
} from '../../server/src/lib/chat/workdir.ts';
import { gitWorktreeCommonDir } from '../../server/src/lib/git.ts';
import { chatAppFixture, TEST_MODEL_REF, seedChatFile } from './helpers/chat-turns.js';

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

test('свободный чат выбирает зарегистрированный ворктри без задачи и запускается в нём', async (t) => {
  const f = await fixture(t);
  const copy = path.join(await fs.realpath(f.root), 'рабочая копия');
  const git = (...args) => execFileSync('git', ['-C', f.first, ...args]);

  git('init', '-q');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'init', '--allow-empty');
  git('worktree', 'add', '-qb', 'task-1234', copy);

  const prefs = f.input.prefs.read();
  const nested = path.join(f.first, 'module');

  await fs.mkdir(nested);
  prefs.projects.nested = { repos: [{ key: 'a', dir: nested }], defaultRepoKey: 'a' };
  execFileSync('git', ['-C', f.second, 'init', '-q']);

  const common = await fs.realpath(path.join(f.first, '.git'));
  const unrelatedCommon = await fs.realpath(path.join(f.second, '.git'));

  assert.equal(await gitWorktreeCommonDir(f.first), common);
  assert.equal(await gitWorktreeCommonDir(copy), common);
  assert.equal(await gitWorktreeCommonDir(f.second), unrelatedCommon);
  assert.equal(await gitWorktreeCommonDir(nested), null);

  const runs = [];
  let during;
  const { app } = await chatAppFixture(t, {
    prefs,
    configOverrides: { profilesDir: f.input.config.profilesDir },
    executor: {
      id: TEST_MODEL_REF.provider,
      workdir: { switch: 'resume', roots: 'multi' },
      async run(options) {
        runs.push(options);
        during = await app.codeWorktreeUsage([copy, f.second]);

        return { reply: 'Готово' };
      },
    },
  });
  const catalogUrl = '/api/chat/workdir/sample/worktrees';
  const catalog = await app.inject(catalogUrl);

  assert.equal(catalog.statusCode, 200, catalog.body);
  assert.deepEqual(catalog.json().worktrees, [{
    repoKey: 'a',
    path: copy,
    branch: 'task-1234',
  }]);
  assert.equal((await app.inject('/api/chat/workdir/unknown/worktrees')).statusCode, 404);

  const nestedCatalog = await app.inject('/api/chat/workdir/nested/worktrees');

  assert.equal(nestedCatalog.statusCode, 200, nestedCatalog.body);
  assert.deepEqual(nestedCatalog.json().worktrees, []);

  const chatKey = 'worktree-chat';
  const stored = await seedChatFile(app, {
      id: chatKey,
      modelRef: TEST_MODEL_REF,
      messages: [],
    });

  assert.equal(stored.statusCode, 200, stored.body);

  const workdir = {
    kind: 'project',
    projectId: 'sample',
    repoKey: 'a',
    worktreePath: copy,
  };
  const preview = (candidate = workdir) => app.inject({
    method: 'POST',
    url: '/api/chat/workdir/preview',
    payload: { chatKey, candidate: { taskId: null, workdir: candidate } },
  });
  const unrelated = await preview({ ...workdir, worktreePath: f.second });

  assert.equal(unrelated.json().error, 'workdir_unknown_worktree');

  const nestedChoice = {
    kind: 'project',
    projectId: 'nested',
    repoKey: 'a',
  };
  const nestedTarget = await preview(nestedChoice);
  const otherBranch = await preview({ ...nestedChoice, worktreePath: copy });

  assert.equal(nestedTarget.json().target.cwd, await fs.realpath(nested));
  assert.equal(otherBranch.json().error, 'workdir_unknown_worktree');

  const target = await preview();

  assert.equal(target.statusCode, 200, target.body);
  assert.equal(target.json().target.cwd, copy);
  assert.deepEqual(target.json().target.extraDirs, []);

  const changed = await app.inject({
    method: 'POST',
    url: '/api/chat/workdir/change',
    payload: {
      chatKey,
      workdir,
      taskId: null,
      transfer: 'resume',
      operationId: 'choose-worktree',
      expectedRevision: target.json().revision,
      expectedWorkspaceKey: target.json().workspaceKey,
    },
  });

  assert.equal(changed.statusCode, 200, changed.body);
  assert.deepEqual(changed.json().chat.workdir, workdir);
  assert.equal(changed.json().chat.taskId, null);

  const idle = await app.codeWorktreeUsage([copy, f.second]);

  assert.equal(idle.chats.get(copy), 1);
  assert.equal(idle.chats.get(f.second), 0);
  assert.equal(idle.active.size, 0);

  const sent = await app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: {
      chatKey,
      modelRef: TEST_MODEL_REF,
      message: 'Продолжай',
    },
  });

  assert.equal(sent.statusCode, 200, sent.body);
  assert.equal(runs[0]?.cwd, copy);
  assert.equal(during.chats.get(copy), 1);
  assert.deepEqual([...during.active], [copy]);

  // Некорректная переменная имитирует отказ настоящего Git при неизменном дереве.
  const oldGitConfigCount = process.env.GIT_CONFIG_COUNT;

  process.env.GIT_CONFIG_COUNT = 'invalid';

  try {
    for (const response of [await app.inject(catalogUrl), await preview()]) {
      assert.equal(response.statusCode, 503, response.body);
      assert.equal(response.json().error, 'workdir_worktrees_unavailable');
    }
  } finally {
    if (oldGitConfigCount === undefined) {
      delete process.env.GIT_CONFIG_COUNT;
    } else {
      process.env.GIT_CONFIG_COUNT = oldGitConfigCount;
    }
  }

  assert.equal((await preview()).json().target.cwd, copy);

  git('worktree', 'remove', copy);

  assert.deepEqual((await app.inject(catalogUrl)).json().worktrees, []);
  assert.equal((await preview()).json().error, 'workdir_unknown_worktree');

  const refused = await app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: {
      chatKey,
      modelRef: TEST_MODEL_REF,
      message: 'Попробуй ещё раз',
    },
  });

  assert.equal(refused.statusCode, 409, refused.body);
  assert.equal(refused.json().error, 'workdir_unknown_worktree');
  assert.equal(runs.length, 1);
});

test('каталог сохраняет исправный ворктри при сбое соседней копии и репозитория', async (t) => {
  const f = await fixture(t);
  const root = await fs.realpath(f.root);
  const broken = path.join(root, 'a-broken');
  const healthy = path.join(root, 'z-healthy');
  const oldGitDir = path.join(root, 'old-repo', '.git');
  const git = (...args) => execFileSync('git', ['-C', f.first, ...args]);

  git('init', '-q');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'init', '--allow-empty');
  git('worktree', 'add', '-qb', 'broken', broken);
  git('worktree', 'add', '-qb', 'healthy', healthy);

  // Git видит регистрацию, но файл .git в копии ссылается на каталог до переезда.
  await fs.writeFile(path.join(broken, '.git'), `gitdir: ${path.join(oldGitDir, 'worktrees', 'a-broken')}\n`);
  await fs.writeFile(path.join(f.second, '.git'), `gitdir: ${oldGitDir}\n`);

  const { app } = await chatAppFixture(t, {
    prefs: f.input.prefs.read(),
    configOverrides: { profilesDir: f.input.config.profilesDir },
  });
  const catalog = await app.inject('/api/chat/workdir/sample/worktrees');

  assert.equal(catalog.statusCode, 200, catalog.body);
  assert.deepEqual(catalog.json().worktrees, [{
    repoKey: 'a',
    path: healthy,
    branch: 'healthy',
  }]);
  await assert.rejects(resolveChatWorkdir({
    ...f.input,
    workdir: {
      kind: 'project',
      projectId: 'sample',
      repoKey: 'a',
      worktreePath: broken,
    },
  }), { code: 'workdir_worktrees_unavailable', statusCode: 503 });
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

test('Windows выбирает отдельную папку только при пересечении профиля с TEMP', async (t) => {
  const { root, first: home, second: outside } = await fixture(t);
  const temp = path.join(home, 'AppData', 'Local', 'Temp');
  const alias = path.join(root, 'temp-alias');

  await fs.mkdir(temp, { recursive: true });
  await fs.symlink(temp, alias, 'junction');
  assert.deepEqual(await newChatHome('win32', home, temp), { windowsWorkspace: true });
  assert.deepEqual(await newChatHome('win32', home, alias), { windowsWorkspace: true });
  assert.deepEqual(await newChatHome('win32', home, outside), {});
  assert.deepEqual(await newChatHome('linux', home, temp), {});
  assert.deepEqual(await newChatHome('darwin', home, temp), {});

  const work = path.join(home, 'GrigDesk', 'Workspace');
  const [first, second] = await Promise.all([
    prepareWindowsWorkspace(home, temp),
    prepareWindowsWorkspace(home, temp),
  ]);

  assert.equal(first, await fs.realpath(work));
  assert.equal(second, first);
  assert.equal((await fs.stat(first)).isDirectory(), true);
  assert.equal(await prepareWindowsWorkspace(home, outside), first);
  await assert.rejects(prepareWindowsWorkspace(home, work), { code: 'workdir_unavailable' });
});

test('Windows не создаёт рабочую папку за ссылкой и не открывает вместо неё весь профиль', async (t) => {
  const { first: home, second: outside } = await fixture(t);
  const parent = path.join(home, 'GrigDesk');

  await fs.symlink(outside, parent, 'junction');
  await assert.rejects(prepareWindowsWorkspace(home, outside), { code: 'workdir_unavailable' });
  assert.deepEqual(await fs.readdir(outside), []);

  await fs.unlink(parent);
  await fs.mkdir(parent);
  await fs.symlink(home, path.join(parent, 'Workspace'), 'junction');
  await assert.rejects(prepareWindowsWorkspace(home, outside), { code: 'workdir_unavailable' });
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

  const saved = await history.readOne('chat');

  assert.equal(saved.workdir.path, f.first);
  assert.equal(saved.taskId, '12');
  assert.equal(saved.sessionId, null);
  assert.equal(saved.workdirState.seed, 'Память');

  // Клиентских snapshot-записей нет, но guard назначения живёт в lower-слое:
  // companion-чату рабочую папку меняет только сервисный transition.
  const ensured = await history.ensureByPurpose({ purpose: 'companion', taskId: '77' });

  await assert.rejects(
    history.saveOne({
      ...ensured.chat,
      workdir: { kind: 'path', path: f.second },
      updatedAt: Date.now() + 1,
    }),
    { code: 'workdir_change_required' },
  );

  // Реплика нового хода сервером не трогает выбор: patchExecution — серверный шов.
  await history.patchExecution('chat', () => ({ draft: 'заметка' }));

  const afterDraft = await history.readOne('chat');

  assert.equal(afterDraft.workdir.path, f.first);
  assert.equal(afterDraft.taskId, '12');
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
  await history.saveMeta({ defMode: 'auto' });

  const read = await history.readMetaRaw();

  await history.closeCatalog();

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
