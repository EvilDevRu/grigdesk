import { createHash } from 'node:crypto';
import { openAsBlob } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export const packageName = 'com.grigdesk.app';
export const targets = ['rustore', 'github', 'play'] as const;

export type Channel = typeof targets[number];

export interface Package {
  file: string;
  blob: Blob;
  version: string;
  versionCode: number;
  sha256: string;
}

// Ошибки, которые можно показать в журнале задания. Никогда не публикуем
// тело ответа внешней службы, ключи подписи и заголовки запроса.
export class ReleaseError extends Error {}

// Единый отказ для проверок перед необратимым действием и для ошибок API.
// Условие сужает тип полученных из сети данных и не выводит их содержимое.
export function check(value: unknown, reason: string): asserts value {
  if (!value) {
    throw new ReleaseError(reason);
  }
}

// Только эта серия использует смещение +4. Смена формата версии требует
// явного решения, чтобы новый APK обновлял уже установленные приложения.
export function codeFor(version: string): number {
  check(/^0\.3\.[1-9]\d{0,8}$/.test(version), 'Ожидается номер версии Qt вида 0.3.22.');

  return Number(version.split('.')[2]) + 4;
}

// Сертификат штатной подписи фиксируется владельцем до сборки.
// Допускаем запись отпечатка из keytool с разделителями и без них.
export function certificatePin(certificate: string) {
  const pin = certificate.trim().replaceAll(':', '').toLowerCase();

  check(/^[0-9a-f]{64}$/.test(pin), 'Проверьте отпечаток сертификата подписи.');

  return pin;
}

// Повторно связываем байты с версией и сертификатом из защищённого задания.
// Не доверяем пути из загруженного архива и не выбираем первый попавшийся APK.
export async function readPackage(
  root: string,
  channel: Channel,
  version: string,
  certificate: string,
): Promise<Package> {
  const versionCode = codeFor(version);
  const suffix = channel === 'play' ? 'aab' : 'apk';
  const file = `grigdesk-qt-${version}-${channel}.${suffix}`;
  const pin = certificatePin(certificate);
  const data = JSON.parse(await readFile(join(root, 'metadata.json'), 'utf8'));

  check(data.channel === channel && data.package === packageName, 'Другой пакет или канал.');
  check(data.version === version && data.versionCode === versionCode, 'Версия не совпала.');
  check(data.file === file, 'Неверное имя пакета.');
  check(data.certificateSha256 === pin, 'Другой сертификат подписи.');

  const blob = await openAsBlob(join(root, file));
  const hash = createHash('sha256');

  check(blob.size > 0 && data.size === blob.size, 'Размер пакета изменился.');

  for await (const chunk of blob.stream()) {
    hash.update(chunk);
  }

  const sha256 = hash.digest('hex');

  check(data.sha256 === sha256, 'Контрольная сумма пакета изменилась.');

  return {
    file,
    version,
    versionCode,
    sha256,
    blob,
  };
}

// За отправку отвечает одна попытка. При обрыве запроса магазин мог его
// принять, поэтому перед повтором человек проверяет состояние в консоли.
export async function request(
  send: typeof fetch,
  step: string,
  url: string,
  init: RequestInit,
): Promise<unknown> {
  let response: Response;

  try {
    response = await send(url, {
      ...init,
      redirect: 'error',
      signal: AbortSignal.timeout(600_000),
    });
  } catch {
    throw new ReleaseError(`${step} — сбой сети. Проверьте состояние в консоли.`);
  }

  check(response.ok, `${step} — HTTP ${response.status}. Проверьте доступ и состояние в консоли.`);

  try {
    return await response.json();
  } catch {
    throw new ReleaseError(`${step} — неизвестный ответ. Проверьте состояние в консоли.`);
  }
}

// Разрешённые проценты общие для поэтапного выпуска в двух магазинах.
// Отсутствие процента не должно случайно открывать публикацию для всех.
export function rollout(value: string): number {
  check(['5', '10', '25', '50', '75', '100'].includes(value), 'Неверная доля выпуска.');

  return Number(value);
}

// Печатаем только собственные диагностические сообщения. В частности,
// исключение OpenSSL или сетевой библиотеки может содержать входные данные.
export function report(error: unknown): void {
  const fallback = 'Проверьте файлы выпуска и настройки доступа.';

  console.error(error instanceof ReleaseError ? error.message : fallback);
  process.exitCode = 1;
}
