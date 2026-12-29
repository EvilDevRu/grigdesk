import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);

// Зависимости Qt Quick, XCB, Wayland и мультимедиа одни и те же у пакета
// и у чистой машины приёмки. Сборка использует заголовки дополнительно.
export const qtRuntimePackages = [
  'libopengl0', 'libgl1', 'libegl1', 'libgbm1', 'libdrm2', 'libxkbcommon-x11-0',
  'libxcb-cursor0', 'libxcb-icccm4', 'libxcb-image0', 'libxcb-keysyms1', 'libxcb-randr0',
  'libxcb-render-util0', 'libxcb-shape0', 'libxcb-xkb1', 'libxcb-sync1', 'libxcb-xfixes0',
  'libxcb-glx0', 'libx11-xcb1', 'libxext6', 'libxrandr2', 'libwayland-client0',
  'libwayland-cursor0', 'libwayland-egl1', 'libfontconfig1', 'libdbus-1-3', 'libpulse0',
  'libsecret-1-0', 'libglib2.0-0', 'libgssapi-krb5-2', 'libbrotli1', 'libstdc++6',
] as const;

/**
 * Сборка и проверка deb используют одну строку Depends.
 * В deb всегда есть окно, у которого на x64 минимум выше серверного.
 */
export function debDependencies(glibc: string): string {
  const [major, minor] = glibc.split('.').map(Number);
  const minimum = major! < 2 || major === 2 && minor! < 34 ? '2.34' : glibc;

  return [
    `libc6 (>= ${minimum})`, 'curl', 'gzip', 'coreutils', 'fuse3 | fuse', ...qtRuntimePackages,
  ].join(', ');
}

/**
 * Плоские имена задают состав локального источника для ZIP и deb.
 * Имя индекса соответствует тому же каналу, что закреплён в скрипте.
 */
export function offlinePackageFiles(channel: 'release' | 'dev') {
  return [
    'grigdesk-install', 'grigdesk-install.sha256', 'grigdesk-install.sig',
    'grigdesk-maintenance.gz', `${channel}.json`, 'desktop.tar.gz', 'server.tar.gz', 'control.tar.gz',
  ];
}

/**
 * Упаковывает плоский набор обычных файлов без повторного сжатия.
 * Вызывающий передаёт закрытую опись и путь в своей временной папке.
 */
export async function zipStore(source: string, output: string, files: readonly string[]): Promise<void> {
  for (const file of files) {
    const stat = await fs.lstat(path.join(source, file)).catch(() => null);

    if (!stat?.isFile()) {
      throw new Error(`offline_input_invalid: ${file}`);
    }
  }

  await execute('7z', ['a', '-tzip', '-mx=0', path.resolve(output), ...files], {
    cwd: source,
    timeout: 180_000,
  });
}

/**
 * Создаёт ZIP рядом с входными файлами.
 * Внешнее имя появляется только после успешного завершения архиватора.
 */
export async function buildStableLinuxZip(directory: string, version: string): Promise<string> {
  if (!/^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/u.test(version)) {
    throw new Error('offline_zip_version_invalid');
  }

  const name = `grigdesk-${version}-linux-x64-offline.zip`;
  const output = path.join(directory, name);
  const work = await fs.mkdtemp(path.join(directory, '.offline-zip-'));

  try {
    const partial = path.resolve(work, name);

    await zipStore(directory, partial, offlinePackageFiles('release'));
    await fs.rename(partial, output);

    return output;
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const directory = path.resolve(process.argv[2] ?? 'release-artifacts');
  const version = process.env.GRIGDESK_RELEASE_VERSION ?? '';

  process.stdout.write(`${await buildStableLinuxZip(directory, version)}\n`);
}
