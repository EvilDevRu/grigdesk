import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';

const execute = promisify(execFile);

type FileKind = 'directory' | 'file' | 'immutable' | 'owner';

/**
 * Фабрика открывает путь относительно удержанного корня. Для целого файла
 * усечение недопустимо, а префикс текста ограничен отдельно от размера файла.
 */
export async function readWindowsContainedBytes(
  factory: string, root: string, relative: string, maxBuffer: number, mode: 'prefix' | 'file',
): Promise<Buffer | null> {
  const result = await execute(factory, [
    '_windows-read-contained', root, relative, String(maxBuffer),
    ...(mode === 'file' ? ['file'] : []),
  ], {
    encoding: 'buffer',
    timeout: 5000,
    windowsHide: true,
    maxBuffer,
  }).catch((error: unknown) => {
    const code = (error as { code?: unknown }).code;

    if (code === 3) {
      return null;
    }
    if (mode === 'file' && code === 4) {
      throw Object.assign(new Error('file_too_large'), { code: 'EFBIG' });
    }

    throw error;
  });

  return result?.stdout ?? null;
}

/**
 * На символ UTF-8 нужно до четырёх байтов. Читаем один лишний символ
 * для признака усечения, бинарные данные текстом не считаем.
 */
export async function readWindowsContainedText(
  factory: string, root: string, relative: string, limit: number,
): Promise<string | null> {
  const bytes = await readWindowsContainedBytes(factory, root, relative, (limit + 1) * 4, 'prefix');

  return !bytes || bytes.includes(0) ? null : bytes.toString('utf8').slice(0, limit + 1);
}

/**
 * Проверку DACL и чтение выполняет фабрика через открытый handle.
 * Вызывающий выбирает доверенный исполняемый файл для своей установки.
 */
export async function readWindowsProtectedFile(
  factory: string, file: string, kind: FileKind, limit: number,
): Promise<Buffer> {
  const result = await execute(factory, ['_windows-read-protected', kind, file], {
    encoding: 'buffer',
    timeout: 10000,
    windowsHide: true,
    maxBuffer: limit,
  });

  return result.stdout;
}

/**
 * Каталог создаётся с приватными правами ядра или проверяется с сохранением DACL.
 * Фабрика отвергает псевдонимы и подмену через reparse point.
 */
export async function ensureWindowsProtectedDirectory(factory: string, directory: string): Promise<void> {
  await execute(factory, ['_windows-mkdir-protected', directory], {
    timeout: 10000,
    windowsHide: true,
  });
}

/**
 * Фабрика закрепляет права Win32 до атомарной смены файла.
 * Содержимое передаётся только через stdin.
 */
export async function writeWindowsProtectedFile(
  factory: string, file: string, text: string | Buffer,
): Promise<void> {
  const child = spawn(factory, ['_windows-write-protected', file], {
    stdio: ['pipe', 'ignore', 'ignore'],
    timeout: 15000,
    windowsHide: true,
  });

  try {
    const [[code]] = await Promise.all([
      once(child, 'close'),
      new Promise<void>((resolve, reject) => {
        child.stdin.once('error', reject);
        child.stdin.end(text, resolve);
      }),
    ]);

    if (code === 0) {
      return;
    }
  } catch {
    child.kill();
  }

  throw Object.assign(new Error('windows_private_write_failed'), { code: 'windows_private_write_failed' });
}
