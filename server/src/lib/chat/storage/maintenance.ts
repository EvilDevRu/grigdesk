import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';

import { ChatHistoryError } from '../historyError.ts';
import { attachmentReport } from './attachmentReport.ts';
import { copyTree, publishTree, unsafePath } from './archiveFiles.ts';
import { openDatabase } from './bootstrap.ts';
import type { Maintenance } from './contract.ts';
import type { HistoryDatabase } from './database.ts';
import { unexpectedLayout } from './inventory.ts';
import { exportLegacy } from './legacyExport.ts';
import { dryRun, verifyOriginals } from './migration.ts';
import { claimHistory, regularFile } from './ownership.ts';
import { storagePaths } from './paths.ts';
import { verifyDatabase } from './verification.ts';

/**
 * Проверки и копирование закрепляют UUID до открытия базы. Как и повторное
 * подключение worker, они не могут создать архив или обновить его схему.
 */
async function requireActive(root: string) {
  const { active, dir, file } = storagePaths(root);
  const marker = await regularFile(active);

  if (!marker) {
    throw new ChatHistoryError('history_migration_required', 'Нужна активная версия истории.');
  }
  if (marker.size !== 36 || !lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()
    || !await regularFile(file)) {
    throw new ChatHistoryError('history_inconsistent', 'Утеряна база активной истории.');
  }

  return readFileSync(active, 'utf8');
}

/**
 * На остановленном сервере достаточно полного checkpoint единственного
 * соединения. До завершения копирования новых записей в него не делаем.
 * Чужой процесс не получит каталог даже при сбое проверки.
 */
async function backup(db: HistoryDatabase, out: string) {
  db.checkpoint();

  const tree = { root: db.root, legacy: false };

  await publishTree(db.root, out, copyTree(tree), async (folder) => {
    copyTree(tree, folder);

    const copy = await openDatabase(folder, false, await requireActive(folder));

    try {
      verifyDatabase(copy);
      verifyOriginals(copy);
      copy.checkpoint();
    } finally {
      copy.close();
    }
  });
}

/**
 * Весь тяжёлый ввод-вывод CLI идёт в отдельном потоке. Сначала
 * проверяем входные данные. Dry-run не создаёт даже файла блокировки.
 */
export async function maintain({ op, root, out }: Maintenance) {
  if (!path.isAbsolute(root) || !lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) {
    throw unsafePath();
  }

  const base = realpathSync(root);

  if (base === path.parse(base).root) {
    throw unsafePath();
  }
  if (op === 'dry-run') {
    if (await regularFile(storagePaths(base).active)) {
      throw new ChatHistoryError('history_active', 'История уже перенесена. Используйте verify.');
    }

    return { report: dryRun(base) };
  }
  if (op === 'migrate' && unexpectedLayout(readdirSync(base))) {
    throw new ChatHistoryError('history_layout', 'Укажите каталог помесячных историй чата.');
  }

  const expectedId = op === 'migrate' ? undefined : await requireActive(base);
  const release = await claimHistory(base);

  try {
    const db = await openDatabase(base, op === 'migrate', expectedId);

    try {
      const report = db.report ?? {
        ...verifyOriginals(db),
        state: 'active',
      };

      if (!db.report) {
        report.reused = report.files;
      }

      const verified = verifyDatabase(db, !db.report);

      if (db.report) {
        verified.messages = db.report.messages;
      }

      const attachments = await attachmentReport(db);

      if (op === 'backup') {
        await backup(db, out!);
      }

      const projection = op === 'export' ? await exportLegacy(db, out!) : undefined;

      db.checkpoint();

      return {
        report,
        verified,
        attachments,
        projection,
      };
    } finally {
      db.close();
    }
  } finally {
    release();
  }
}
