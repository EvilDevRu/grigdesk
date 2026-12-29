import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

import { check, readPackage, report, type Package } from './artifact.mts';

// GitHub получает отдельную линейку тегов, чтобы ссылка releases/latest
// осталась за установщиком рабочего стола. Подменять старый тег нельзя.
export function releaseArgs(apk: Package, directory: string, commit: string): string[] {
  check(/^[0-9a-f]{40}$/.test(commit), 'Укажите точный коммит выпуска.');

  return [
    'release', 'create', `qt-android-v${apk.version}`,
    '--latest=false', '--target', commit,
    '--title', `GrigDesk Qt Android ${apk.version}`,
    '--notes-file', '-',
    join(directory, apk.file), join(directory, 'SHA256SUMS'), join(directory, 'metadata.json'),
  ];
}

// Описание поступает через stdin. Передаём GitHub только выбранные файлы,
// не разрешая чужой существующей метке указывать на другой коммит.
async function publish(env: NodeJS.ProcessEnv) {
  const { PACKAGE_DIR, VERSION, QT_CERT_SHA256, NOTES_RU, NOTES_EN, GITHUB_SHA } = env;

  check(PACKAGE_DIR && VERSION && QT_CERT_SHA256 && NOTES_RU && NOTES_RU.trim(),
    'Проверьте параметры выпуска.');

  const apk = await readPackage(PACKAGE_DIR, 'github', VERSION, QT_CERT_SHA256);
  const args = releaseArgs(apk, PACKAGE_DIR, GITHUB_SHA ?? '');
  const ref = `refs/tags/${args[2]}`;
  const refs = execFileSync('gh', ['api', `repos/{owner}/{repo}/git/matching-${ref}`], {
    encoding: 'utf8',
  });

  check(!JSON.parse(refs).some((item: { ref: string }) => item.ref === ref), 'Тег выпуска занят.');

  const notes = [
    NOTES_RU.trim(),
    NOTES_EN?.trim(),
    'Android 11+ · ARM64 · com.grigdesk.app',
    `APK SHA-256 \n\n    ${apk.sha256}`,
  ].filter(Boolean).join('\n\n');

  execFileSync('gh', args, { input: notes, stdio: ['pipe', 'inherit', 'inherit'] });
}

if (import.meta.main) {
  await publish(process.env).catch(report);
}
