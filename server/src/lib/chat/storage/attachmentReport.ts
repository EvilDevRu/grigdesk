import { lstatSync } from 'node:fs';
import path from 'node:path';

import { resolveChatAttachment } from '../attachments.ts';
import type { HistoryDatabase } from './database.ts';

/**
 * Считаем ссылки в сообщениях активных поколений и в черновиках.
 * Повторное использование файла в другом сообщении даёт ещё одну ссылку.
 * Открывать старый абсолютный path из JSON и обходить соседние папки нельзя.
 */
function* linkedFiles(db: HistoryDatabase): Generator<unknown> {
  const links = db.rows<{ data: string }>(`SELECT a.data FROM attachments a
    JOIN messages m ON m.id=a.message JOIN chats c ON c.tape=m.tape`);

  for (const { data } of links) {
    yield JSON.parse(data)?.file;
  }

  for (const { data } of db.rows<{ data: string }>('SELECT data FROM drafts')) {
    const { draftAttachments } = JSON.parse(data);

    if (Array.isArray(draftAttachments)) {
      for (const item of draftAttachments) {
        yield item?.file;
      }
    }
  }
}

/**
 * Для офлайн-отчёта достаточно проверить расположение, без чтения байтов.
 * Потерянное старое вложение не мешает спасению самой переписки.
 * В отчёт не включаем пути, идентификаторы или подписи вложений.
 */
export async function attachmentReport(db: HistoryDatabase) {
  const root = path.join(db.root, 'attachments');
  const present = lstatSync(root, { throwIfNoEntry: false })?.isDirectory();
  const result = {
    references: 0,
    missing: 0,
    unidentified: 0,
  };

  for (const file of linkedFiles(db)) {
    result.references++;

    if (typeof file !== 'string' || !file.trim()) {
      result.unidentified++;

      continue;
    }

    const found = present && await resolveChatAttachment(root, file, { imageOnly: false });

    if (!found || lstatSync(found.path, { throwIfNoEntry: false })?.nlink !== 1) {
      result.missing++;
    }
  }

  return result;
}
