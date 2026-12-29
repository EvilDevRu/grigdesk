import { appendFileSync, readFileSync } from 'node:fs';

import { check, codeFor, report, rollout, targets } from './artifact.mts';

// APK общего выпуска и магазинов используют один счётчик обновлений Android.
// Номер выпуска сервера не меняет версию, которую ожидает системный установщик.
export function qtAndroidVersion(cmake: string) {
  const build = cmake.match(/^set\(GRIGDESK_QT_BUILD ([1-9]\d*)\)$/m)?.[1];
  const version = `0.3.${build}`;
  const versionCode = codeFor(version);

  return {
    version,
    versionCode,
  };
}

// Все входы проверяем до загрузки Qt и до запроса секретов окружения.
// Подпись и отправка требуют точного номера из клиента на основной ветке.
export function plan(env: NodeJS.ProcessEnv, cmake: string) {
  const { version, versionCode } = qtAndroidVersion(cmake);
  const channels = targets.filter(name => env.TARGET === 'all' || env.TARGET === name);

  check(channels.length, 'Выберите канал Qt Android.');
  check(['check', 'sign', 'submit'].includes(env.MODE ?? ''), 'Неизвестный режим запуска.');

  if (env.MODE !== 'check') {
    check(env.GITHUB_REF === 'refs/heads/main', 'Подписывать и отправлять можно только из main.');
    check(env.VERSION, 'Для подписи укажите версию.');
  }

  check(!env.VERSION || env.VERSION === version, `Версия клиента в CMake — ${version}.`);

  if (env.MODE === 'submit') {
    const limit = channels.includes('play') ? 500 : 5000;

    check(env.NOTES_RU?.trim() && env.NOTES_RU.trim().length <= limit,
      `Укажите описание изменений, до ${limit} символов.`);
    check((env.NOTES_EN?.trim().length ?? 0) <= limit, 'Сократите английское описание изменений.');
    rollout(env.ROLLOUT ?? '');

    if (channels.includes('play')) {
      check(['internal', 'production'].includes(env.PLAY_TRACK ?? ''), 'Неизвестный трек Google Play.');
    }
    if (channels.includes('rustore')) {
      check(['MANUAL', 'INSTANTLY'].includes(env.RUSTORE_MODE ?? ''), 'Неизвестный режим RuStore.');
    }
  }

  return {
    version,
    versionCode,
    channels,
  };
}

if (import.meta.main) {
  try {
    const cmake = readFileSync(new URL('../../client/CMakeLists.txt', import.meta.url), 'utf8');
    const { version, versionCode, channels } = plan(process.env, cmake);
    const list = JSON.stringify(channels);

    console.log(`GrigDesk Qt Android ${version} (${versionCode}) — ${channels.join(', ')}`);

    if (process.env.GITHUB_OUTPUT) {
      appendFileSync(process.env.GITHUB_OUTPUT, `version=${version}\nchannels=${list}\n`);
    }
  } catch (error) {
    report(error);
  }
}
