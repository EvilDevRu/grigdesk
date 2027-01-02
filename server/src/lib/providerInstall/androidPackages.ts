import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { get as httpGet, type IncomingMessage } from 'node:http';
import { get as httpsGet } from 'node:https';
import { createConnection } from 'node:net';
import path from 'node:path';
import { Readable } from 'node:stream';

import { isRecord } from '../../../../shared/lib/objects.ts';
import { sha256File } from '../../../../shared/node/hash.ts';
import { downloadReleaseArtifact } from '../../../../shared/node/releaseArchive.ts';
import { InstallEnvironmentError } from './npmEnvironment.ts';

export type AndroidModule = 'dsh' | 'codex';

export interface AndroidRelease {
  version: string;
  size: number;
  sha256: string;
}

export const androidLabels = {
  dsh: 'DSH',
  codex: 'Codex',
};

const maxBytes = 512 * 1024 * 1024;
const maxDescription = 4096;
const channel = process.env.GRIGDESK_ANDROID_PROVIDER_BASE_URL
  || 'https://github.com/EvilDevRu/grigdesk/releases/download/android-providers';
const version = /^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){2}$/u;

function unavailable() {
  return new InstallEnvironmentError('android_package_unavailable',
    'Не удалось получить пакет для Android. Проверьте сеть и наличие выпуска.');
}

/**
 * Файл и адрес задаёт поставка. Из ответа читаем только номер, длину и хеш.
 * Ни клиент, ни загруженный JSON не могут указать локальный путь или другой URL.
 */
export function decodeAndroidRelease(id: AndroidModule, text: string): AndroidRelease {
  if (Buffer.byteLength(text) > maxDescription) {
    throw unavailable();
  }

  let data: unknown;

  try {
    data = JSON.parse(text);
  } catch {
    throw unavailable();
  }

  if (!isRecord(data) || data.format !== 1 || data.module !== id || data.abi !== 'arm64-v8a'
    || typeof data.version !== 'string' || !version.test(data.version)
    || typeof data.size !== 'number' || !Number.isSafeInteger(data.size)
    || data.size <= 0 || data.size > maxBytes
    || typeof data.sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(data.sha256)) {
    throw unavailable();
  }

  return {
    version: data.version,
    size: data.size,
    sha256: data.sha256,
  };
}

/**
 * Отдельный поток Node выдерживает закрытие HTTP-соединения во время записи APK.
 * У общего диспетчера Undici это могло завершить процесс на приостановленном парсере.
 */
function requestFile(url: URL, signal?: AbortSignal): Promise<IncomingMessage> {
  const loopback = url.protocol === 'http:' && url.hostname === '127.0.0.1';

  if ((!loopback && url.protocol !== 'https:') || url.username || url.password) {
    throw unavailable();
  }

  return new Promise((resolve, reject) => {
    const get = loopback ? httpGet : httpsGet;
    const request = get(url, { agent: false, signal }, resolve);

    request.once('error', reject);
  });
}

/**
 * GitHub отдаёт вложение через одну подписанную ссылку. Не передаём cookies,
 * ключи исполнителей или адреса переходов в протокол установки.
 */
async function releaseFetch(url: string, signal?: AbortSignal): Promise<Response> {
  const source = new URL(url);
  let response = await requestFile(source, signal);

  if (response.statusCode === 302 && source.origin === 'https://github.com') {
    response.destroy();

    const target = new URL(response.headers.location ?? '', source);

    if (target.origin !== 'https://release-assets.githubusercontent.com') {
      throw unavailable();
    }

    response = await requestFile(target, signal);
  }
  if (response.statusCode !== 200) {
    response.destroy();

    throw unavailable();
  }

  const stream = Readable.toWeb(response, { strategy: { highWaterMark: 1 } });

  return new Response(stream as ReadableStream<Uint8Array>);
}

/**
 * Сервер фиксирует версию в preview и не перечитывает указатель при подтверждении.
 * Маленький ответ читаем с ограничением и без запуска кода из загруженного архива.
 */
export async function fetchAndroidRelease(id: AndroidModule, signal?: AbortSignal): Promise<AndroidRelease> {
  const timeout = AbortSignal.timeout(12_000);
  const bounded = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const response = await releaseFetch(`${channel}/GrigDesk-${androidLabels[id]}-arm64.json`, bounded);

  if (!response.ok || !response.body) {
    await response.body?.cancel();

    throw unavailable();
  }

  const reader = response.body.getReader();
  const body = Buffer.alloc(maxDescription);
  let length = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();

      if (done) {
        return decodeAndroidRelease(id, body.toString('utf8', 0, length));
      }
      if (value.length > body.length - length) {
        throw unavailable();
      }

      body.set(value, length);
      length += value.length;
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/**
 * Служба и сервер разделяют только закрытый каталог приложения. Файл результата
 * Android читает по SHA, никогда по пути или имени из HTTP-запроса клиента.
 */
export async function androidStore(home: string): Promise<string> {
  const directory = path.join(home, 'provider-apks');

  await fs.mkdir(directory, { recursive: true, mode: 0o700 });

  if (!(await fs.lstat(directory)).isDirectory()) {
    throw unavailable();
  }

  return directory;
}

/**
 * Локальная копия нужна для повторной установки вне сети. Подпись всё равно
 * проверяет служба перед запросом Android, а содержимое проверяется в два этапа.
 */
export async function localAndroidRelease(directory: string, id: AndroidModule) {
  try {
    const file = path.join(directory, id + '.json');
    const info = await fs.lstat(file);

    if (info.isFile() && info.size <= maxDescription) {
      const release = decodeAndroidRelease(id, await fs.readFile(file, 'utf8'));

      if (await validArchive(path.join(directory, release.sha256 + '.apk'), release)) {
        return release;
      }
    }
  } catch {
    // Отсутствующий или повреждённый кэш не подменяет сетевой источник.
  }

  return undefined;
}

async function validArchive(file: string, release: AndroidRelease) {
  const info = await fs.lstat(file).catch(() => null);

  return info?.isFile() && info.size === release.size && await sha256File(file) === release.sha256;
}

/**
 * Ранее загруженное содержимое проверяем повторно после подтверждения плана.
 * Загрузка использует общий лимит, SHA-256 и новый временный файл рядом с целевым.
 */
export async function stageAndroidRelease(directory: string, id: AndroidModule, release: AndroidRelease,
  signal: AbortSignal,
  fetcher: typeof fetch = (url, init) => releaseFetch(String(url), init?.signal ?? undefined),
) {
  signal.throwIfAborted();

  const target = path.join(directory, release.sha256 + '.apk');

  if (await validArchive(target, release)) {
    return;
  }

  const name = `GrigDesk-${androidLabels[id]}-${release.version}-arm64.apk`;
  const temporary = path.join(directory, randomUUID() + '.part');

  try {
    await downloadReleaseArtifact({
      artifact: { ...release, url: `${channel}/${name}` },
      destination: temporary,
      fetcher,
      progress: async () => {},
      signal,
    });
    signal.throwIfAborted();
    await fs.rename(temporary, target);
  } catch {
    signal.throwIfAborted();

    throw unavailable();
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

/**
 * Указатель обновляется только после проверки запуска программы. Не удаляем
 * старую версию во время загрузки или при отказе в системном диалоге.
 */
export async function rememberAndroidRelease(directory: string, id: AndroidModule, release: AndroidRelease) {
  const previous = await localAndroidRelease(directory, id);
  const file = path.join(directory, id + '.json');
  const temporary = path.join(directory, randomUUID() + '.part');
  const receipt = {
    format: 1,
    module: id,
    abi: 'arm64-v8a',
    ...release,
  };

  try {
    await fs.writeFile(temporary, JSON.stringify(receipt), { mode: 0o600, flag: 'wx' });
    await fs.rename(temporary, file);

    if (previous && previous.sha256 !== release.sha256) {
      await fs.rm(path.join(directory, previous.sha256 + '.apk'), { force: true });
    }
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

/**
 * Локальная служба принимает только один запрос от UID приложения. Имена
 * пакетов и каталог для APK заданы с обеих сторон. Произвольных команд нет.
 */
export function requestAndroidPackage(socket: string, id: AndroidModule, release: AndroidRelease | null,
  signal: AbortSignal): Promise<void> {
  if (!/^grigdesk-[a-f0-9-]{36}$/u.test(socket)) {
    throw new InstallEnvironmentError('android_service_unavailable', 'Локальная служба недоступна.');
  }

  signal.throwIfAborted();

  return new Promise((resolve, reject) => {
    const connection = createConnection({ path: '\0' + socket, signal });
    const command = release ? `install ${id} ${release.version} ${release.sha256}` : `remove ${id}`;
    let reply = '';

    connection.setEncoding('utf8');
    connection.setTimeout(6 * 60_000, () => connection.destroy());
    connection.on('connect', () => connection.write(command + '\n'));
    connection.on('data', (data) => {
      reply += data;

      if (reply.length > 64) {
        connection.destroy();
      }
    });
    connection.on('error', () => connection.destroy());
    connection.on('close', () => {
      if (signal.aborted) {
        reject(signal.reason);

        return;
      }

      if (reply === 'ok\n') {
        resolve();

        return;
      }

      const error = reply === 'cancelled\n'
        ? new InstallEnvironmentError('android_package_cancelled', 'Установка отменена на устройстве.')
        : reply === 'signature\n'
          ? new InstallEnvironmentError('android_package_signature', 'Пакет не соответствует серверу.')
          : new InstallEnvironmentError('android_package_failed', 'Android не завершил операцию с пакетом.');

      reject(error);
    });
  });
}
