import { check, packageName, readPackage, report, request, rollout, type Package } from './artifact.mts';

const host = 'https://androidpublisher.googleapis.com';
const path = `/androidpublisher/v3/applications/${packageName}/edits`;

interface Track {
  track: string;
  releases?: Array<{ status: string; versionCodes: string[] }>;
}

// Обновление заменяет список версий трека. Не затираем вручную созданный
// черновик, приостановленный выпуск или ещё идущее развёртывание.
function validateTrack(data: Track, track: string, versionCode: number) {
  check(data?.track === track, 'Не удалось определить трек Google Play.');

  for (const release of data.releases ?? []) {
    check(release.status === 'completed', 'В этом треке Google Play есть незавершённый выпуск.');
    check(release.versionCodes?.every(code => Number(code) < versionCode),
      'В треке Google Play уже есть эта или более новая версия.');
  }
}

// Доступ ограничен короткоживущим токеном учётной записи Google Play.
// Долю тестового трека нельзя менять. Перед фиксацией сверяем код и хеш AAB,
// затем просим Google проверить весь набор изменений в редактировании.
export async function uploadPlay(
  bundle: Package,
  env: NodeJS.ProcessEnv,
  send: typeof fetch = fetch,
): Promise<void> {
  const track = env.PLAY_TRACK;
  const ru = env.NOTES_RU?.trim();
  const en = env.NOTES_EN?.trim();
  const percent = rollout(env.ROLLOUT ?? '');

  check(track === 'internal' || track === 'production', 'Неизвестный трек Google Play.');
  check(ru && ru.length <= 500 && (!en || en.length <= 500), 'Описание Google Play — до 500 символов.');
  check(env.PLAY_ACCESS_TOKEN, 'Не задан токен Google Play.');

  const headers = { Authorization: `Bearer ${env.PLAY_ACCESS_TOKEN}` };
  const json = { ...headers, 'Content-Type': 'application/json' };
  const releaseNotes = [{ language: 'ru-RU', text: ru }];

  if (en) {
    releaseNotes.push({ language: 'en-US', text: en });
  }

  const edit = await request(send, 'Создание изменения', host + path, {
    method: 'POST',
    headers: json,
    body: '{}',
  }) as { id?: string };

  check(edit?.id && /^[a-zA-Z0-9_-]+$/.test(edit.id), 'Нет номера изменения Google Play.');

  const url = `${host}${path}/${edit.id}`;
  const destination = `${url}/tracks/${track}`;
  const current = await request(send, 'Чтение трека', destination, { headers }) as Track;

  validateTrack(current, track, bundle.versionCode);

  const upload = `${host}/upload${path}/${edit.id}/bundles?uploadType=media`;
  const uploaded = await request(send, 'Загрузка AAB', upload, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/octet-stream' },
    body: bundle.blob,
  }) as { versionCode: number; sha256: string };

  check(uploaded?.versionCode === bundle.versionCode && uploaded.sha256 === bundle.sha256,
    'Google Play вернул другую версию или контрольную сумму.');

  const staged = track === 'production' && percent < 100;
  const release = {
    name: bundle.version,
    versionCodes: [String(bundle.versionCode)],
    releaseNotes,
    status: staged ? 'inProgress' : 'completed',
    userFraction: staged ? percent / 100 : undefined,
  };

  await request(send, 'Обновление трека', destination, {
    method: 'PUT',
    headers: json,
    body: JSON.stringify({ track, releases: [release] }),
  });
  await request(send, 'Проверка изменения', `${url}:validate`, { method: 'POST', headers });
  // По умолчанию API отзовёт уже начатую проверку и отправит изменения заново.
  // При одновременной модерации оставляем решение владельцу приложения.
  const commit = `${url}:commit?changesInReviewBehavior=ERROR_IF_IN_REVIEW`;

  await request(send, 'Применение изменения', commit, { method: 'POST', headers });
  console.log(`Google Play — версия ${bundle.version} отправлена в трек ${track}.`);
}

if (import.meta.main) {
  const { PACKAGE_DIR, VERSION, QT_CERT_SHA256 } = process.env;

  await readPackage(PACKAGE_DIR ?? '', 'play', VERSION ?? '', QT_CERT_SHA256 ?? '')
    .then(bundle => uploadPlay(bundle, process.env))
    .catch(report);
}
