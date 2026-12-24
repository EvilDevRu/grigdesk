import { isUtf8 } from 'node:buffer';

import type { ChatArtifactRuns } from './artifactRuns.ts';

const LIMIT = 1024 * 1024;

/**
 * Передаём один самодостаточный HTML из зарегистрированного запуска чата.
 * Проверяем тот же дескриптор до и после чтения, не следуем по ссылкам.
 */
export async function readVisualization(runs: ChatArtifactRuns, chatId: string, requested: unknown) {
  if (typeof requested !== 'string' || Buffer.byteLength(requested) > 4096
    || !/\.html?$/iu.test(requested) || /[\\\p{Cc}\p{Cf}]/u.test(requested)) {
    return null;
  }

  const file = await runs.openFile(chatId, requested).catch(() => null);

  if (!file) {
    return null;
  }

  try {
    const before = await file.stat();

    if (!before.isFile() || before.nlink !== 1 || before.size === 0 || before.size > LIMIT) {
      return null;
    }

    const buffer = Buffer.alloc(before.size);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    const after = await file.stat();

    if (bytesRead !== buffer.length || before.size !== after.size || before.ctimeMs !== after.ctimeMs
      || before.mtimeMs !== after.mtimeMs || after.nlink !== 1 || buffer.includes(0) || !isUtf8(buffer)) {
      return null;
    }

    return buffer.toString('utf8');
  } catch {
    return null;
  } finally {
    await file.close();
  }
}
