import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import { sha256 } from '../../../shared/node/hash.ts';
import { listCodeBranches } from './codeBranchWorker.mts';
import { CodeGitError, gitWorktreeCommonDir, listGitWorktrees } from './git.ts';
import type { GitWorktree } from './git.ts';
import { readSandboxRegistry } from './sandboxes/registry.ts';

export interface WorktreeScope {
  dir: string;
  stateDir?: string;
  protectedPaths: string[];
  hidden: (folder: string) => boolean;
  usage?: (roots: string[]) => Promise<{
    chats: Map<string, number>;
    active: Set<string>;
  }>;
}

interface TreeRow {
  path: string;
  name: string;
  main: boolean;
  registered: boolean;
  branch: string;
  task: string;
  pipeline: boolean;
  chats: number;
  changes: number;
  blocked: string;
  version: string;
}

const run = promisify(execFile);
const digest = /^[a-f0-9]{64}$/u;
const gitId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;

/**
 * Команда выполняется только на сервере в уже проверенном дереве.
 * Git не должен подхватывать checkout вызывающего процесса, хуки или запускать подмодули.
 */
async function git(root: string, args: string[], timeout = 6_000): Promise<string> {
  const { stdout } = await run('git', [
    '-C', root, '-c', 'core.hooksPath=/dev/null', '-c', 'submodule.recurse=false',
    '-c', 'core.fsmonitor=false', ...args,
  ], {
    timeout,
    maxBuffer: 8 * 1024 * 1024,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      GIT_OPTIONAL_LOCKS: '0',
      GIT_DIR: undefined,
      GIT_COMMON_DIR: undefined,
      GIT_WORK_TREE: undefined,
      GIT_INDEX_FILE: undefined,
    },
  });

  return stdout;
}

function fail(code: string, status = 409): never {
  throw new CodeGitError('worktree_' + code, 'Операция с рабочей копией отклонена.', status);
}

/**
 * Пути из профиля могут указывать на дополнительное дерево. Право управлять копиями
 * даёт только корень этого репозитория, а не произвольный вложенный каталог.
 */
async function inventory(scope: WorktreeScope) {
  const dir = await fs.realpath(scope.dir);
  const common = await gitWorktreeCommonDir(dir);

  if (!common || scope.hidden(dir)) {
    fail('unavailable');
  }

  const trees = await listGitWorktrees(dir);
  const main = trees.find((tree) => tree.main);

  if (!main || !trees.some((tree) => tree.path === dir && !tree.prunable)
    || scope.hidden(main.path) || await gitWorktreeCommonDir(main.path) !== common) {
    fail('unavailable');
  }

  return {
    dir,
    common,
    main,
    trees,
  };
}

/**
 * Статус -z содержит один элемент на путь, в том числе при правке после добавления в индекс.
 * У переименования второе имя продолжает запись. Обычный git worktree remove может стереть
 * игнорируемые файлы вместе с чистой папкой, поэтому проверяем и их.
 */
async function status(root: string) {
  const raw = await git(root, [
    'status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignored=matching',
    '--ignore-submodules=none',
  ]);
  const records = raw.split('\0');
  let changes = 0;
  let ignored = false;

  for (let index = 0; index < records.length - 1; index += 1) {
    const code = records[index]!.slice(0, 2);

    if (code === '!!') {
      ignored = true;
    } else {
      changes += 1;
    }
    if (/[RC]/u.test(code)) {
      index += 1;
    }
  }

  return { changes, ignored };
}

/**
 * Повторно проверяем обе стороны связи .git и worktrees/<id>/gitdir. Отдельная
 * регистрация того же репозитория не даёт права удалить соседнюю папку.
 */
async function validateAdmin(tree: GitWorktree, common: string, admin: string) {
  const pointer = path.join(tree.path, '.git');

  if (path.dirname(admin) !== path.join(common, 'worktrees') || !gitId.test(tree.head)
      || !(await fs.lstat(pointer)).isFile()) {
    fail('unavailable');
  }

  const link = await fs.readFile(path.join(admin, 'gitdir'), 'utf8');
  const target = path.resolve(admin, link.replace(/\r?\n$/u, ''));

  if (target !== pointer
      || await git(tree.path, ['symbolic-ref', 'HEAD']) !== 'refs/heads/' + tree.branch + '\n'
      || await git(tree.path, ['rev-parse', '--verify', 'HEAD']) !== tree.head + '\n') {
    fail('unavailable');
  }
}

/**
 * Файлы с skip-worktree или assume-unchanged не обязательно появляются в status.
 * Пока индекс скрывает их от проверки, не выдаём разрешение на удаление папки.
 */
async function maskedFiles(root: string) {
  const records = await git(root, ['ls-files', '-v', '-z', '--cached']);

  return /(?:^|\0)[a-zS] /u.test(records);
}

/**
 * Подпись связывает подтверждение с каталогом на диске, служебной записью, веткой и HEAD.
 * Даже заново созданное по тому же адресу дерево требует нового подтверждения.
 */
async function inspect(row: TreeRow, tree: GitWorktree, common: string): Promise<void> {
  if (await fs.realpath(tree.path) !== tree.path || await gitWorktreeCommonDir(tree.path) !== common) {
    fail('unavailable');
  }

  const info = await fs.lstat(tree.path);
  const location = await git(tree.path, ['rev-parse', '--absolute-git-dir']);
  const admin = await fs.realpath(location.slice(0, -1));
  const metadata = await fs.lstat(admin);
  const state = await status(tree.path).catch(() => null);

  if (!state) {
    row.blocked ||= 'unchecked';

    return;
  }

  row.changes = state.changes;

  if (row.blocked) {
    return;
  }

  await validateAdmin(tree, common, admin);

  const pending = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge',
    'rebase-apply', 'sequencer', 'BISECT_LOG', 'index.lock'];
  const files = await fs.readdir(admin);

  if (state.changes) {
    row.blocked = 'dirty';
  } else if (state.ignored) {
    row.blocked = 'ignored';
  } else if (pending.some((marker) => files.includes(marker))) {
    row.blocked = 'busy';
  }
  if (row.blocked) {
    return;
  }

  const masked = await maskedFiles(tree.path).catch(() => null);

  if (masked !== false) {
    row.blocked = masked ? 'masked' : 'unchecked';

    return;
  }

  row.version = sha256(JSON.stringify([
    tree.path, tree.branch, tree.head, info.dev, info.ino, info.birthtimeMs,
    admin, metadata.dev, metadata.ino, metadata.birthtimeMs,
  ]));
}

/**
 * Связи определяются реестром и короткими шапками чатов. Имя ветки и похожий
 * на номер задачи суффикс папки не дают права удалять или управлять стендом.
 */
async function occupancy(scope: WorktreeScope, trees: GitWorktree[]) {
  const [usage, stands, registered] = await Promise.all([
    scope.usage?.(trees.map((tree) => tree.path)),
    scope.stateDir ? readSandboxRegistry(scope.stateDir, { requireComplete: true }).catch(() => null) : null,
    Promise.all(scope.protectedPaths.map((dir) => fs.realpath(dir).catch(() => dir))),
  ]);
  const held = new Map<string, { task: string; pipeline: boolean }>();

  for (const stand of stands ?? []) {
    for (const repo of stand.repos) {
      const root = await fs.realpath(repo.path).catch(() => repo.path);

      held.set(root, { task: stand.task, pipeline: stand.pipeline });
    }
  }

  return {
    usage,
    held,
    checked: stands !== null,
    protectedPaths: [...scope.protectedPaths, ...registered],
  };
}

/**
 * Приоритет запретов сохраняет самую полезную причину в меню. Основная папка,
 * регистрации и чужие служебные каталоги не становятся кандидатами на удаление.
 */
function protectedTree(protectedPaths: string[], tree: GitWorktree, row: TreeRow): string {
  if (tree.main) {
    return 'main';
  }
  if (row.task) {
    return 'stand';
  }
  if (row.registered || protectedPaths.some((dir) =>
    dir === tree.path || dir.startsWith(tree.path + path.sep))) {
    return 'registered';
  }
  if (tree.locked || tree.detached || !tree.branch) {
    return tree.locked ? 'locked' : 'detached';
  }
  if (row.chats) {
    return 'chat';
  }

  return '';
}

/**
 * Полные пути нужны только для выбора строк из каталога Git. Запрос не превращает
 * произвольное значение query в адрес для чтения из файловой системы.
 */
export function worktreePaths(wanted: unknown): string[] {
  let visible: unknown;

  try {
    visible = wanted === undefined ? [] : JSON.parse(String(wanted));
  } catch {
    fail('invalid', 400);
  }

  if (!Array.isArray(visible) || visible.length > 6 || visible.some((item) =>
    typeof item !== 'string' || item.length > 4096
    || !path.isAbsolute(item) || path.resolve(item) !== item)) {
    fail('invalid', 400);
  }

  return visible;
}

/**
 * Проверки состояния ограничены видимым фрагментом списка. Непроверенная строка
 * не получает версию удаления, а сбой одной папки не скрывает остальные.
 */
export async function worktreeList(scope: WorktreeScope, visible: string[], refs = false) {
  const paths = new Set(visible);
  const { dir, common, main, trees } = await inventory(scope);
  const { usage, held, checked, protectedPaths } = await occupancy(scope, trees);
  const branches = refs ? await listCodeBranches(main.path) : [];
  const rows = await Promise.all(trees.map(async (tree): Promise<TreeRow> => {
    const root = tree.path;
    const stand = held.get(root);
    const row: TreeRow = {
      path: root,
      name: path.basename(root),
      main: tree.main,
      branch: tree.branch,
      registered: root === dir,
      task: stand?.task ?? '',
      pipeline: stand?.pipeline ?? false,
      chats: usage?.chats.get(root) ?? 0,
      changes: -1,
      blocked: '',
      version: '',
    };

    if (tree.prunable || scope.hidden(root)) {
      row.blocked = 'unavailable';

      return row;
    }

    row.blocked = protectedTree(protectedPaths, tree, row);

    if (!row.blocked && !usage) {
      row.blocked = 'unchecked';
    } else if (!row.blocked && usage?.active.has(root)) {
      row.blocked = 'agent';
    } else if (!row.blocked && !checked) {
      row.blocked = 'registry';
    }

    if (paths.has(root)) {
      try {
        await inspect(row, tree, common);
      } catch {
        row.blocked = 'unavailable';
      }
    }

    return row;
  }));

  return { trees: rows, branches };
}

/**
 * Путь создаётся рядом с основной копией. Существующую папку, ссылку или путь
 * внутри другого дерева не используем даже при совпадении предложенного имени.
 */
function targetPath(scope: WorktreeScope, main: string, input: unknown): string {
  if (typeof input !== 'string' || input !== input.trim() || input.length > 4096
    || /[\x00-\x1f\\]/u.test(input) || path.resolve(input) !== input
    || path.dirname(input) !== path.dirname(main) || input === main
    || path.basename(input).startsWith('.') || scope.hidden(input)
    || scope.protectedPaths.some((dir) => dir === input || dir.startsWith(input + path.sep))) {
    fail('folder', 400);
  }

  return input;
}

/**
 * Из ответа клиента разрешаем только полное имя ссылки из свежего списка.
 * Новая ветка начинается с проверенного коммита, существующая должна быть свободна.
 */
async function creationArgs(root: string, body: Record<string, unknown>, target: string) {
  const branches = await listCodeBranches(root);
  const source = branches.find((row) => row.ref === body.ref);
  const name = body.branch;

  if (!source || !gitId.test(source.commit) || source.commit !== body.expectedCommit) {
    fail('stale');
  }
  if (typeof name !== 'string' || name.length > 250 || /[\x00-\x1f]/u.test(name)) {
    fail('invalid', 400);
  }
  if (!name) {
    if (source.kind !== 'local' || source.occupied || source.name.startsWith('-')) {
      fail('occupied');
    }

    return { branch: source.name, args: ['--', target, source.name] };
  }
  if (branches.some((item) => item.ref === 'refs/heads/' + name)) {
    fail('occupied');
  }

  const checked = await git(root, ['check-ref-format', '--branch', name]).catch(() => '');

  if (checked !== name + '\n' || name === 'HEAD') {
    fail('invalid', 400);
  }

  return { branch: name, args: ['-b', name, '--', target, source.commit] };
}

/**
 * Резервируем только новое имя. При ошибке допустимо убрать лишь собственный пустой
 * каталог. Ветку и частично созданный Git checkout автоматически не удаляем.
 */
export async function addWorktree(scope: WorktreeScope, root: string, body: Record<string, unknown>) {
  const { main, trees } = await inventory(scope);

  if (root !== main.path) {
    fail('invalid', 400);
  }

  const target = targetPath(scope, root, body.path);
  const { branch, args } = await creationArgs(root, body, target);

  if (trees.some((row) => row.path === target)) {
    fail('folder');
  }

  await fs.mkdir(target).catch(() => fail('folder'));

  const reserved = await fs.lstat(target);

  try {
    await git(root, ['worktree', 'add', '--quiet', ...args], 90_000);
  } catch (error) {
    const current = await fs.lstat(target).catch(() => null);

    if (current?.ino === reserved.ino && current.dev === reserved.dev) {
      await fs.rmdir(target).catch(() => undefined);
    }

    throw error;
  }

  const created = (await listGitWorktrees(root)).find((tree) => tree.path === target);

  if (!created || created.branch !== branch || created.head !== body.expectedCommit) {
    fail('stale');
  }

  return {
    ok: true,
    tree: {
      path: target,
      name: path.basename(target),
      branch,
      main: false,
    },
  };
}

/**
 * Повторная проверка выполняется внутри очереди мутаций, после решения человека.
 * Git получает полный путь из реестра без --force. Удаление никогда не удаляет ветку.
 */
export async function removeWorktree(scope: WorktreeScope, root: string, expected: unknown) {
  if (typeof expected !== 'string' || !digest.test(expected)) {
    fail('invalid', 400);
  }

  const snapshot = await worktreeList(scope, [root]);
  const row = snapshot.trees.find((tree) => tree.path === root);

  if (!row || row.blocked) {
    fail(row?.blocked || 'stale');
  }
  if (row.version !== expected) {
    fail('stale');
  }

  await git(scope.dir, ['worktree', 'remove', '--', row.path], 90_000);

  return { ok: true };
}
