import path from 'node:path';
import { existsSync } from 'node:fs';

import { installationCandidate } from '../../../shared/node/bundleLayout.ts';

const FALLBACK_PATH = '/usr/local/bin:/usr/bin:/bin';

/**
 * Локальный ELF тоже работает в режиме packaged. Рабочую копию узнаём
 * по сборщику рядом с физическим bin, сохраняя раскладку установленного поколения.
 */
function utilityDirectory(bin: string): string {
    const builder = path.join(path.dirname(bin), 'tools/build-go-utilities.sh');

    if (existsSync(builder) && !installationCandidate(path.join(bin, 'grigdesk-server'))) {
        return path.join(bin, 'utilities');
    }

    return bin;
}

/**
 * Студия и презентации запускают один и тот же voice без поиска по PATH.
 * Явный путь сохраняется и при ошибке запуска, чтобы не подменить выбранный пакет.
 */
export function voiceBinaryPath(bin: string, override?: string | null): string {
    return override || path.join(utilityDirectory(bin), 'voice');
}

/**
 * CLI этой установки доступны дочерним агентам без симлинков в домашнем каталоге.
 * В рабочей копии утилиты находятся рядом с остальными командами в bin/utilities.
 * Подписанная установка передаёт каталог поколения, подготовленный при запуске.
 */
export function grigDeskCliPath(
    rootDir: string,
    inheritedPath: string | undefined = process.env.PATH,
    binDirectory?: string,
): string {
    const directories = String(inheritedPath || FALLBACK_PATH).split(path.delimiter);

    if (rootDir && path.isAbsolute(rootDir)) {
        const bin = binDirectory ?? path.join(rootDir, 'bin');

        directories.unshift(utilityDirectory(bin), bin);
    }

    return [...new Set(directories)].join(path.delimiter);
}
