import { promises as fs } from 'node:fs';
import path from 'node:path';

import { ChatHistoryError } from './historyError.ts';

const MAX_RECEIPT_BYTES = 32 * 1024 * 1024;

/**
 * Журнал находится внутри уже проверенного корня истории. Ни один
 * уровень ниже него нельзя перенаправить через символьную ссылку.
 */
export async function receiptDirectory(dir: string) {
  const stat = await fs.lstat(dir).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') {
      throw error;
    }

    return null;
  });

  if (stat && !stat.isDirectory()) {
    throw new ChatHistoryError('history_path', 'Небезопасный путь к журналу чата.');
  }

  return !!stat;
}

/**
 * Повреждённая или чужая запись не подтверждает приём. Сам факт её
 * существования запрещает использовать имя до ручной сверки. Все писатели
 * одного id входят сюда под общей очередью владельца каталога.
 */
export async function assertFreeReceipt(root: string, file: string) {
  const dir = path.dirname(file);

  if (!await receiptDirectory(root) || (dir !== root && !await receiptDirectory(dir))) {
    return;
  }

  if (await receiptExists(file)) {
    throw new ChatHistoryError('history_receipt_conflict', 'Имя занято непроверенной квитанцией чата.');
  }
}

/**
 * Даже повреждённый или слишком большой резерв требует сохранения
 * своего владельца до ручной проверки. Пользовательский текст не читаем.
 */
async function receiptExists(file: string) {
  try {
    await fs.lstat(file);

    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }

    return false;
  }
}

/**
 * Удаление старого статуса разрешено только при отсутствии результата.
 * Проверяем адресно при истечении срока, без списка всех файлов на старте.
 */
export async function hasResult(dirs: string[], id: string) {
  for (const dir of dirs) {
    if (await receiptDirectory(dir) && await receiptExists(path.join(dir, id + '.json'))) {
      return true;
    }
  }

  return false;
}

/**
 * В начале работы каталог ещё может не существовать. Ошибку разрешений
 * не приравниваем к пустому журналу. opendir читает имена порциями.
 */
export async function* receiptFiles(dir: string, folders = false) {
  if (!await receiptDirectory(dir)) {
    return;
  }

  const directory = await fs.opendir(dir);

  for await (const item of directory) {
    if (folders ? !item.isDirectory() : !item.name.endsWith('.json')) {
      continue;
    }
    if (!folders && !item.isFile()) {
      throw new ChatHistoryError('history_path', 'Недопустимый путь к квитанции чата.');
    }

    yield item.name;
  }
}

/**
 * Имя записи проверяет журнал. Не обходим ссылки и не раскрываем
 * ошибочный пользовательский JSON в ответе или журнале сервера.
 */
export async function readReceipt(file: string): Promise<unknown> {
  try {
    const stat = await fs.lstat(file);

    if (!stat.isFile() || stat.nlink !== 1) {
      throw new ChatHistoryError('history_path', 'Недопустимый путь к квитанции чата.');
    }
    if (stat.size > MAX_RECEIPT_BYTES) {
      return null;
    }

    const raw = await fs.readFile(file);

    try {
      return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
    } catch {
      return null;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }

    throw error;
  }
}
