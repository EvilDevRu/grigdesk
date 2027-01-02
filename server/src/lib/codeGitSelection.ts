import fs from 'node:fs/promises';
import path from 'node:path';

import { sha256 } from '../../../shared/node/hash.ts';
import type { CodeActionOptions, CodeGitEntry } from '../../../shared/plugins/code/codeContracts.ts';
import {
  cleanUntracked,
  CodeGitError,
  discardWorktreeChanges,
  stageWorktreeChanges,
  unstageWorktreeChanges,
  worktreeChanges,
} from './git.ts';
import { reviewGit } from './codeGitReview.ts';
import { diskVersion, RecoveryDraft, selectionIndex, type GitRecovery } from './codeGitRecovery.ts';

export type HiddenPolicy = (absolute: string) => boolean;

/**
 * Обходит только обычные каталоги, не раскрывая служебные имена и ссылки.
 * Полный состав включает неизменённые и игнорируемые файлы, которых нет в diff.
 */
export async function inspectNewDirectory(root: string, directory: string, hidden: HiddenPolicy) {
  const untracked = new Set((await reviewGit(root, ['ls-files', '--others', '--exclude-standard', '-z']))
    .toString().split('\0').filter(Boolean));
  const tracked = (await reviewGit(root, ['ls-files', '--cached', '-z']))
    .toString().split('\0').filter(Boolean);

  if (tracked.some((file) => file === directory || file.startsWith(`${directory}/`))) {
    throw new CodeGitError('protected_directory', 'В папке есть отслеживаемые файлы.', 409);
  }

  const inventory: string[] = [];

  /**
   * Входит только в разрешённые обычные каталоги.
   * Любой неизвестный leaf запрещает удаление всей папки до первого эффекта.
   */
  const visit = async (relative: string): Promise<void> => {
    const absolute = path.join(root, relative);

    if (hidden(absolute)) {
      throw new CodeGitError('protected_directory', 'Папка содержит служебные данные.', 409);
    }

    const stat = await fs.lstat(absolute);

    if (stat.isSymbolicLink()) {
      throw new CodeGitError('protected_directory', 'Папка содержит символическую ссылку.', 409);
    }

    if (stat.isDirectory()) {
      for (const name of (await fs.readdir(absolute)).sort()) {
        await visit(`${relative}/${name}`);
      }
    } else if (stat.isFile() && untracked.has(relative)) {
      inventory.push(relative);
    } else {
      throw new CodeGitError(
        'protected_directory',
        'В папке есть игнорируемое или служебное содержимое.',
        409,
      );
    }
  };

  await visit(directory);

  return inventory;
}

/**
 * Снимок затрагивает только выбранные пути, без глобального хеша индекса.
 * Индексирование первой порции поэтому не инвалидирует независимую вторую.
 */
async function selectionToken(
  root: string,
  options: CodeActionOptions,
  files: CodeGitEntry[],
  backup?: RecoveryDraft,
) {
  const names = files.flatMap((file) => file.oldPath ? [file.oldPath, file.path] : [file.path]);
  const paths = [...new Set(names)].sort();
  const stages = await selectionIndex(root, paths);
  const sides = [];

  if (backup) {
    backup.index = stages;
  }

  for (const file of paths) {
    const version = backup ? await backup.capture(root, file) : await diskVersion(root, file, false);

    sides.push([file, stages.entries.get(file), version]);
  }

  return sha256(JSON.stringify([
    stages.identity, options.action, options.group, options.section, options.directory, options.paths, sides,
  ]));
}

/**
 * Редактор передаёт конкретную секцию и явные пути даже для свёрнутой
 * папки. Только удаление каталога требует проверки всего его содержимого.
 */
function validSection({ action, group, section, directory }: CodeActionOptions) {
  if (section === undefined) {
    return true;
  }

  if (directory) {
    return action === 'delete-new-dir' && section === 'untracked';
  }

  if (action === 'discard') {
    return section === 'work';
  }
  if (action === 'clean-new') {
    return section === 'untracked';
  }

  return group === 'staged' ? section === 'staged' : ['work', 'untracked', 'conflicts'].includes(section);
}

function reversible(options: CodeActionOptions) {
  return options.section && ['discard', 'clean-new', 'delete-new-dir'].includes(options.action);
}

/**
 * В Qt одна группа Git разделена на три. Если за время просмотра файл
 * сменил группу, он не должен попасть в действие над соседней секцией.
 */
function sectionOf(file: CodeGitEntry) {
  if (file.group === 'staged') {
    return 'staged';
  }

  if (file.status === 'U') {
    return 'conflicts';
  }

  return file.untracked ? 'untracked' : 'work';
}

/**
 * Отбирает точные допустимые leaf-пути в свежей Git-группе.
 * Исключения возвращаются с причинами; destructive действия не подменяют друг друга.
 */
export async function previewGitAction(
  root: string,
  options: CodeActionOptions,
  hidden: HiddenPolicy,
  backup?: RecoveryDraft,
) {
  const actions = ['stage', 'unstage', 'discard', 'clean-new', 'delete-new-dir'];
  const section = options.section;

  if (!actions.includes(options.action)
    || options.group !== (options.action === 'unstage' ? 'staged' : 'work')
    || !validSection(options)
    || (options.action === 'delete-new-dir' && !options.directory)
    || (!!options.directory === !!options.paths)
    || (options.paths && (!options.paths.length || options.paths.length > (section ? 10000 : 500)))) {
    throw new CodeGitError('bad_action', 'Некорректная область Git-действия.', 400);
  }

  const changes = await worktreeChanges(root, { withContent: false });
  const files = options.group === 'work' ? changes.files : changes.staged;
  const byPath = new Map(files.map((entry) => [entry.path, entry]));
  const scope = options.action === 'delete-new-dir'
    ? await inspectNewDirectory(root, options.directory || '', hidden)
    : options.paths || files.filter((file) => file.path.startsWith(`${options.directory}/`))
      .map((file) => file.path);
  const eligible: CodeGitEntry[] = [];
  const excluded: { path: string; reason: string }[] = [];

  if (section && scope.length > 10000) {
    throw new CodeGitError('bad_paths', 'Выберите не больше 10 000 файлов.', 400);
  }

  const tracked = new Set((await reviewGit(root, ['ls-files', '--cached', '-z']))
    .toString().split('\0').filter(Boolean));

  for (const file of new Set(scope)) {
    const entry = byPath.get(file);
    let reason = '';

    if (hidden(path.join(root, file)) || (entry?.oldPath && hidden(path.join(root, entry.oldPath)))) {
      reason = 'Служебный путь недоступен.';
    } else if (!entry || (section && sectionOf(entry) !== section)) {
      reason = 'Изменение отсутствует в выбранной группе.';
    } else if (options.action === 'discard' && (['U', 'A'].includes(entry.status) || !tracked.has(file))) {
      reason = 'Откат не затрагивает конфликты и новые файлы.';
    } else if (['clean-new', 'delete-new-dir'].includes(options.action) && tracked.has(file)) {
      reason = 'Удалять можно только неотслеживаемые файлы.';
    }

    if (reason) {
      excluded.push({ path: file, reason });
    } else if (entry) {
      eligible.push(entry);
    }
  }

  const draft = reversible(options) ? backup || new RecoveryDraft() : undefined;

  return {
    token: await selectionToken(root, options, eligible, draft),
    ...(section ? { section } : {}),
    eligible,
    excluded,
  };
}

/**
 * Удаляет только опустевшие каталоги внутри явно выбранной папки.
 * Непустой каталог сохраняется, никакого рекурсивного rm здесь нет.
 */
async function pruneDirectories(root: string, directory: string, files: string[]) {
  const parents = new Set<string>([directory]);

  for (const file of files) {
    let parent = path.posix.dirname(file);

    while (parent === directory || parent.startsWith(`${directory}/`)) {
      parents.add(parent);
      parent = path.posix.dirname(parent);
    }
  }

  for (const parent of [...parents].sort((a, b) => b.length - a.length)) {
    try {
      await fs.rmdir(path.join(root, parent));
    } catch (error) {
      if (!['ENOENT', 'ENOTEMPTY'].includes((error as NodeJS.ErrnoException).code || '')) {
        throw error;
      }
    }
  }
}

/**
 * Пересверяет preview до первой записи и выполняет порции последовательно.
 * При сбое сохраняет честный ledger, уже выполненные порции не повторяются.
 */
export async function executeGitAction(
  root: string,
  options: CodeActionOptions,
  hidden: HiddenPolicy,
  recovery?: GitRecovery,
) {
  const backup = reversible(options) ? new RecoveryDraft() : undefined;
  const preview = await previewGitAction(root, options, hidden, backup);

  if (preview.token !== options.token || (options.section && preview.excluded.length)
    || (backup && !recovery)) {
    throw new CodeGitError(
      'stale_changes',
      'Состав или содержимое изменились. Подтверди свежий список.',
      409,
    );
  }

  const completed: { path: string }[] = [];
  const failed: { path: string; reason: string }[] = [];
  let unattempted: { path: string }[] = [];
  const paths = preview.eligible.map((file) => file.path);

  for (let offset = 0; offset < paths.length; offset += 500) {
    const batch = paths.slice(offset, offset + 500);
    let writing = false;
    const beforeWrite = backup ? async (files: string[]) => {
      await backup.check(root, files);
      writing = true;
    } : undefined;

    try {
      if (options.action === 'stage') {
        await stageWorktreeChanges(root, { paths: batch });
      } else if (options.action === 'unstage') {
        await unstageWorktreeChanges(root, { paths: batch });
      } else if (options.action === 'discard') {
        await discardWorktreeChanges(root, { paths: batch, beforeWrite });
      } else {
        await cleanUntracked(root, { paths: batch, beforeWrite });
      }

      completed.push(...batch.map((file) => ({ path: file })));
    } catch {
      const processed = writing && backup ? await backup.processed(root, batch) : new Set<string>();

      for (const file of batch) {
        if (processed.has(file)) {
          completed.push({ path: file });
        } else {
          failed.push({ path: file, reason: 'Git отклонил операцию.' });
        }
      }

      if (failed.length) {
        unattempted = paths.slice(offset + 500).map((file) => ({ path: file }));
        break;
      }
    }
  }

  if (backup && recovery) {
    await recovery.remember(root, backup, completed.map((entry) => entry.path));
  }

  if (options.action === 'delete-new-dir' && !failed.length && !preview.excluded.length) {
    await pruneDirectories(root, options.directory!, paths);
  }

  return {
    ok: !failed.length,
    completed,
    failed,
    unattempted,
  };
}
