import { createPrivateKey, sign } from 'node:crypto';

import { check, packageName, readPackage, report, request, rollout, type Package } from './artifact.mts';

const base = 'https://public-api-m.rustore.ru/public';
const versions = `${base}/v1/application/${packageName}/version`;
const pending = [
  'DRAFT', 'PARTIAL_ACTIVE', 'READY_FOR_PUBLICATION', 'TAKEN_FOR_MODERATION', 'MODERATION', 'AUTO_CHECK',
];
const moderator = 'Нажмите «Попробовать без подключения». Откройте чат или «Разделы» → «Доска». '
  + 'Для выхода вернитесь к списку чатов и нажмите стрелку вверху.';

interface Result {
  code?: string;
  body?: unknown;
}

interface Version {
  versionStatus: string;
  versionCode: number;
  testingType: string | null;
}

interface VersionPage {
  content: Version[];
  pageNumber: number;
  totalElements: number;
  totalPages: number;
}

// Даже успешный HTTP-статус может содержать ошибку магазина. Ответ метода
// выдачи токена не должен оказаться в исключении или в выводе GitHub Actions.
async function call(send: typeof fetch, step: string, url: string, init: RequestInit) {
  const result = await request(send, step, url, init) as Result;

  check(result?.code === 'OK', `RuStore отклонил запрос «${step}». Проверьте консоль.`);

  return result.body;
}

// В консоли RuStore ключ уже представлен как base64 от PKCS#8.
// Подписываем строку с тем же представлением времени, которое отправим в JSON.
async function authorize(send: typeof fetch, env: NodeJS.ProcessEnv) {
  const keyId = env.RUSTORE_KEY_ID?.trim();
  const encoded = env.RUSTORE_PRIVATE_KEY_BASE64?.trim();

  check(keyId && encoded, 'Нужны RUSTORE_KEY_ID и RUSTORE_PRIVATE_KEY_BASE64.');

  const key = createPrivateKey({
    key: Buffer.from(encoded, 'base64'),
    format: 'der',
    type: 'pkcs8',
  });

  check(key.asymmetricKeyType === 'rsa', 'Нужен ключ API RuStore.');

  const timestamp = new Date().toISOString().replace('Z', '+00:00');
  const signature = sign('RSA-SHA512', Buffer.from(keyId + timestamp), key).toString('base64');
  const body = await call(send, 'Авторизация RuStore', `${base}/auth/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      keyId,
      timestamp,
      signature,
    }),
  }) as { jwe?: string };

  check(typeof body?.jwe === 'string' && body.jwe, 'RuStore не выдал токен.');

  return { 'Public-Token': body.jwe };
}

// Создание черновика через API может удалить предыдущий. ALL охватывает релизы
// и альфа-версии, поэтому черновики беты запрашиваем отдельно. Неполный ответ
// не даёт разрешения создавать версию. Удалять черновики этот клиент не умеет.
async function preflight(send: typeof fetch, headers: HeadersInit, versionCode: number) {
  let active = false;

  for (const type of ['ALL', 'BETA']) {
    const query = new URLSearchParams({
      filterTestingType: type,
      versionStatuses: ['ACTIVE', ...pending].join(','),
      page: '0',
      size: '100',
    });
    const data = await call(send, 'Проверка версий RuStore', `${versions}?${query}`, {
      method: 'GET',
      headers,
    }) as VersionPage;

    check(Array.isArray(data?.content) && data.pageNumber === 0 && data.totalPages <= 1
      && data.totalElements === data.content.length, 'RuStore вернул неполный список версий.');

    for (const item of data.content) {
      check(item?.versionStatus === 'ACTIVE', 'В RuStore есть черновик или незавершённый выпуск.');
      check(Number.isSafeInteger(item.versionCode) && item.versionCode < versionCode,
        'В RuStore уже есть эта или более новая версия.');

      if (type === 'ALL' && item.testingType === null) {
        active = true;
      }
    }
  }

  check(active, 'Сначала опубликуйте первую релизную версию через RuStore Консоль.');
}

// До первого изменения проверяем настройки и весь список текущих версий.
// При сбое после создания черновика в журнале останется его номер для разбора.
export async function uploadRuStore(
  apk: Package,
  env: NodeJS.ProcessEnv,
  send: typeof fetch = fetch,
): Promise<number> {
  const whatsNew = env.NOTES_RU?.trim();
  const partialValue = rollout(env.ROLLOUT ?? '');

  check(whatsNew && whatsNew.length <= 5000, 'Укажите изменения для RuStore, до 5000 символов.');
  check(env.RUSTORE_MODE === 'MANUAL' || env.RUSTORE_MODE === 'INSTANTLY', 'Неверный тип публикации.');

  const headers = await authorize(send, env);

  await preflight(send, headers, apk.versionCode);

  const id = await call(send, 'Создание черновика', versions, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      whatsNew,
      moderInfo: moderator,
      publishType: env.RUSTORE_MODE,
      partialValue,
    }),
  });

  check(typeof id === 'number' && Number.isSafeInteger(id) && id > 0, 'Неизвестный номер черновика.');
  console.log(`RuStore — создан черновик ${id}. При сбое проверьте его вручную.`);

  const form = new FormData();

  form.set('file', apk.blob, apk.file);
  await call(send, 'Загрузка APK', `${versions}/${id}/apk?isMainApk=true`, {
    method: 'POST',
    headers,
    body: form,
  });
  await call(send, 'Отправка на модерацию', `${versions}/${id}/commit`, {
    method: 'POST',
    headers,
  });
  console.log(`RuStore — версия ${id} передана на модерацию, ${env.RUSTORE_MODE}, ${partialValue}%.`);

  return id;
}

if (import.meta.main) {
  const { PACKAGE_DIR, VERSION, QT_CERT_SHA256 } = process.env;

  await readPackage(PACKAGE_DIR ?? '', 'rustore', VERSION ?? '', QT_CERT_SHA256 ?? '')
    .then(apk => uploadRuStore(apk, process.env))
    .catch(report);
}
