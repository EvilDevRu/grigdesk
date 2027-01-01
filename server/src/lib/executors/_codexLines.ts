import type { Readable } from 'node:stream';

import { translate } from '../../../../shared/i18n/catalogs.ts';
import { createCodexPreview, type CodexPreviewNotification } from './_codexPreview.ts';

const LIMIT_MIB = 32;
const LIMIT_BYTES = LIMIT_MIB * 1024 * 1024;

/**
 * В stdout Codex каждое сообщение JSON-RPC занимает одну строку. Проверяем байты до
 * склейки и декодирования, даже если процесс так и не прислал разделитель или EOF.
 * Обработчик может закрыть сессию прямо во время разбора первой строки порции.
 */
export function readCodexLines(
  input: Readable,
  onLine: (line: string) => void,
  onError: (error: Error) => void,
  onPreview?: (event: CodexPreviewNotification, bytes: number) => void,
) {
  let closed = false;
  let pending = Buffer.alloc(0);
  let used = 0;
  let preview: ReturnType<typeof createCodexPreview> | undefined;

  /**
   * После закрытия освобождаем накопленную строку и игнорируем хвост stdout.
   * Обработчик ошибок остаётся до уничтожения потока при завершении процесса.
   */
  function close() {
    closed = true;
    pending = Buffer.alloc(0);
    preview = undefined;
    input.off('data', onData);
    input.off('end', onEnd);
  }

  function fail(error: Error) {
    if (!closed) {
      close();
      onError(error);
    }
  }

  function tooLarge() {
    const message = translate('core.chatCodexLineTooLarge', { limit: LIMIT_MIB });

    fail(Object.assign(new Error(message), { code: 'CODEX_LINE_TOO_LARGE' }));
  }

  /**
   * Только живая сессия знает, как принять сокращённое уведомление.
   * Переходим на потоковое чтение один раз и освобождаем исходную порцию.
   */
  function writePreview(part: Buffer) {
    if (!preview) {
      const first = used ? pending.subarray(0, used) : part;

      if (!onPreview || !/^\s*\{/u.test(first.toString('utf8', 0, 64))) {
        return false;
      }

      const buffer = pending.length === LIMIT_BYTES ? pending : Buffer.allocUnsafe(LIMIT_BYTES);

      preview = createCodexPreview(buffer);

      if (!preview.write(pending.subarray(0, used))) {
        return false;
      }

      pending = Buffer.alloc(0);
    }

    return preview.write(part);
  }

  /**
   * Целые строки читаем прямо из входного буфера. Для фрагментов увеличиваем
   * ёмкость геометрически, чтобы не копировать весь префикс с каждой порцией.
   */
  function onData(chunk: Buffer) {
    let start = 0;

    while (!closed && start < chunk.length) {
      const newline = chunk.indexOf(0x0a, start);
      const end = newline < 0 ? chunk.length : newline;
      const size = used + (end - start);

      if (size > LIMIT_BYTES) {
        if (!writePreview(chunk.subarray(start, end))) {
          tooLarge();

          return;
        }

        used = size;

        if (newline >= 0) {
          flush();
        }
      } else if (used === 0 && newline >= 0) {
        onLine(chunk.toString('utf8', start, end));
      } else {
        if (size > pending.length) {
          const capacity = Math.min(LIMIT_BYTES, Math.max(size, pending.length * 2));
          const next = Buffer.allocUnsafe(capacity);

          pending.copy(next, 0, 0, used);
          pending = next;
        }

        chunk.copy(pending, used, start, end);
        used = size;

        if (newline >= 0) {
          flush();
        }
      }

      start = end + 1;
    }
  }

  /**
   * Декодируем целую строку, чтобы сохранить символы на границах порций.
   * Живая сессия между ходами не должна удерживать память большого ответа.
   */
  function flush() {
    if (preview) {
      const event = preview.finish();
      const bytes = used;

      preview = undefined;
      used = 0;

      if (!event) {
        tooLarge();

        return;
      }

      onPreview?.(event, bytes);

      return;
    }

    const text = pending.toString('utf8', 0, used);

    pending = Buffer.alloc(0);
    used = 0;
    onLine(text);
  }

  function onEnd() {
    if (used > 0) {
      flush();
    }

    close();
  }

  input.on('error', fail);
  input.once('end', onEnd);
  input.on('data', onData);

  return { close };
}
