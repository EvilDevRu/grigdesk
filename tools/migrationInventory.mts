// Инвентарь миграции на TypeScript: что из СОБСТВЕННОГО исполняемого кода ещё
// осталось на JavaScript.
//
// Список нужен не для отчёта, а как рубеж: пока миграция идёт, новый файл легко
// заводится «как соседний», и остаток тогда не уменьшается, а растёт незаметно.
// Поэтому список хранится снимком и сверяется тестом: убыль требует обновить
// снимок в том же заходе, а новая запись в нём — сознательное решение человека.

import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));

// Рабочие данные и готовые зависимости не входят в перечень исходников.
const SKIP_DIRS = new Set([
    '.git',
    '.generated',
    '.state',
    'node_modules',
    'dist',
    'profiles',
    'chats',
    '3d',
    'venv',
    '__pycache__',
]);

// Эти корневые каталоги содержат данные пользователя, а не исходники продукта.
// Исключение только для корня сохраняет обход server/src/plugins и одноимённых тестовых фикстур.
const DATA_ROOT_DIRS = new Set(['agents', 'telegram', 'github', 'plugins', 'routes']);

// Область плана: у каждой свой владелец правок и свой этап. Порядок важен —
// файл относится к ПЕРВОЙ подошедшей области, поэтому вложенные пути идут выше.
const AREAS: readonly { id: string; prefix: string }[] = [
    { id: 'tracker', prefix: 'tracker/' },
    { id: 'bin', prefix: 'bin/' },
    { id: 'cli', prefix: 'cli/' },
    { id: 'deploy', prefix: 'deploy/' },
    { id: 'server', prefix: 'server/src/' },
    { id: 'serverScripts', prefix: 'server/scripts/' },
    { id: 'relay', prefix: 'relay/' },
    { id: 'shared', prefix: 'shared/' },
    { id: 'tools', prefix: 'tools/' },
    { id: 'engine', prefix: 'engine/' },
    { id: 'tests', prefix: 'tests/' },
];

// Собственный исполняемый JavaScript во всех формах, которые вообще может встретить
// этот проект. JSX здесь пока не встречается, но его отсутствие должно быть фактом
// проверки, а не следствием того, что расширение забыли перечислить.
// Единственный разрешённый JavaScript вне остатка миграции. У каждой строки своя
// причина и своё условие снятия: «оставили как было» причиной не считается.
export interface CompatibilityEntry {
    path: string;
    reason: string;
    removeWhen: string;
    // Файл выпускается сборкой и в репозитории отсутствует: проверять его наличие
    // нечем, но и остатком миграции он не является.
    generated?: boolean;
}

export const COMPATIBILITY: readonly CompatibilityEntry[] = Object.freeze([
    {
        path: 'server/src/app.js',
        reason: 'Установленный юнит запускает именно это имя; лаунчер до перерендера юнита.',
        removeWhen: 'Человек перерисовал юнит из шаблона и подтвердил удачный перезапуск.',
    },
    {
        path: 'server/src/lib/chat/permission-mcp.js',
        reason: 'Живой сервер запускает файл по пути из дерева на каждый ход агента.',
        removeWhen: 'Сервер перезапущен на новом коде, и всплывашка разрешений проверена.',
    },
    {
        path: 'server/src/lib/executors/work-mcp.js',
        reason: 'Живой сервер запускает файл на каждую сессию; он же монтируется в песочницу.',
        removeWhen: 'Сервер перезапущен, инструменты grigdesk-work доступны в чате.',
    },
    {
        path: 'server/src/lib/executors/_direct-ssh-policy-hook.js',
        reason: 'Хук запускается на каждый Bash-вызов агента; его отсутствие тихо снимает запрет.',
        removeWhen: 'Сервер перезапущен, прямой SSH в чате по-прежнему блокируется.',
    },
    {
        path: 'server/src/workers/grigdesk-update-worker.js',
        reason: 'Обновлятель прошлой версии запускает воркер по этому имени.',
        removeWhen: 'Обновление прошло хотя бы один релиз с новым именем воркера.',
    },
    {
        path: 'tests/server/grigdesk-release.test.js',
        reason: 'Старый воркер обновления прогоняет этот файл в НОВОМ дереве без флагов.',
        removeWhen: 'Обновлятель на TypeScript установлен минимум один релиз.',
    },

]);

const CODE_EXTENSIONS = ['.js', '.mjs', '.cjs', '.jsx'];

export interface MigrationInventory {
    // Собственный исполняемый JavaScript по областям плана.
    legacy: Record<string, string[]>;
}

/**
 * Перечисляет исходники, исключая чужие зависимости и результаты сборки.
 * Каталоги с данными пользователя пропускаются только в корне проекта.
 */
function walk(dir: string, out: string[] = [], root: string = dir): string[] {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) {
            const nested = join(dir, entry.name);

            const nestedPath = relative(root, nested).split(sep).join('/');

            if (SKIP_DIRS.has(entry.name)
                || (dir === root && DATA_ROOT_DIRS.has(entry.name))
                || /^bin\/qt-(android|client|toolchain)$/.test(nestedPath)
                || nestedPath === 'tracker/.cache') {
                continue;
            }

            walk(nested, out, root);
        } else if (entry.isFile()) {
            out.push(join(dir, entry.name));
        }
    }

    return out;
}

function areaOf(path: string): string | null {
    for (const area of AREAS) {
        if (path.startsWith(area.prefix)) {
            return area.id;
        }
    }

    return null;
}

/**
 * Возвращает отсортированные пути относительно корня репозитория.
 * Области с собственным JavaScript сохраняются в снимке по отдельности.
 */
export function collectMigrationInventory(root: string = REPO_ROOT): MigrationInventory {
    const legacy: Record<string, string[]> = {};

    for (const absolute of walk(root)) {
        const path = relative(root, absolute).split(sep).join('/');
        const area = areaOf(path);

        if (!area) {
            continue;
        }
        if (!CODE_EXTENSIONS.some((extension) => path.endsWith(extension))) {
            continue;
        }
        (legacy[area] ??= []).push(path);
    }

    for (const files of Object.values(legacy)) {
        files.sort();
    }

    return { legacy };
}

// Общие проверки сред: каждая называет свой набор файлов, и вместе они обязаны
// накрыть весь собственный TypeScript. Область без своего проекта проверяется
// «на глаз» — компилятор о ней просто не знает.
const GENERAL_PROJECTS: readonly { config: string; compiler: string }[] = [
    { config: 'server/tsconfig.json', compiler: 'server/node_modules/.bin/tsc' },
    // Тесты проверяются той же базой, что и проверяемый ими код: до этих проектов
    // перенесённый на TypeScript тест компилятор не открывал вовсе.
    { config: 'server/tsconfig.tests.json', compiler: 'server/node_modules/.bin/tsc' },
];

const TS_EXTENSIONS = ['.ts', '.mts', '.cts', '.tsx'];

/** Файлы, которые проект берёт по своим include/exclude — без обхода импортов. */
function projectFiles(root: string, project: { config: string; compiler: string }): string[] {
    const { config, compiler } = project;
    const shown = execFileSync(join(root, compiler), ['-p', join(root, config), '--showConfig'], {
        encoding: 'utf8',
        maxBuffer: 32 * 1024 * 1024,
    });
    const parsed: unknown = JSON.parse(shown);
    const files = (parsed as { files?: unknown }).files;
    const base = join(root, config, '..');

    return (Array.isArray(files) ? files : [])
        .map((file) => relative(root, join(base, String(file))).split(sep).join('/'));
}

/**
 * Собственный TypeScript, которого не видит ни одна общая проверка. Пустой список —
 * условие миграции: файл вне проекта компилятором не читается вовсе, и «зелёный
 * typecheck» о нём ничего не говорит.
 */
export function uncheckedTypeScript(root: string = REPO_ROOT): string[] {
    const covered = new Set(GENERAL_PROJECTS.flatMap((project) => projectFiles(root, project)));
    const unchecked: string[] = [];

    for (const absolute of walk(root)) {
        const path = relative(root, absolute).split(sep).join('/');

        if (!areaOf(path) || !TS_EXTENSIONS.some((extension) => path.endsWith(extension))) {
            continue;
        }
        if (covered.has(path)) {
            continue;
        }

        unchecked.push(path);
    }

    return unchecked.sort();
}

/**
 * Остаток, который ещё нужно перенести: весь собственный JavaScript за вычетом
 * списка совместимости. Именно это число обязано дойти до нуля — «сколько всего
 * .js в дереве» им не является, потому что часть файлов остаётся по контракту.
 */
export function remainingBeyondCompatibility(root: string = REPO_ROOT): string[] {
    const allowed = new Set(COMPATIBILITY.map((entry) => entry.path));

    return Object.values(collectMigrationInventory(root).legacy)
        .flat()
        .filter((path) => !allowed.has(path))
        .sort();
}

export const MIGRATION_BASELINE_PATH = fileURLToPath(
    new URL('../tests/fixtures/migration-inventory-baseline.json', import.meta.url),
);

/** Снимок остатка с диска: по нему тест узнаёт о новом файле вне проверки типов. */
export function readMigrationBaseline(): MigrationInventory {
    return JSON.parse(readFileSync(MIGRATION_BASELINE_PATH, 'utf8')) as MigrationInventory;
}

const invokedAsCli = process.argv[1]
    && process.argv[1] === fileURLToPath(import.meta.url);

if (invokedAsCli) {
    const inventory = collectMigrationInventory();

    if (process.argv.includes('--write')) {
        writeFileSync(MIGRATION_BASELINE_PATH, `${JSON.stringify(inventory, null, 2)}\n`);
        process.stdout.write(`снимок остатка обновлён: ${MIGRATION_BASELINE_PATH}\n`);
    } else if (process.argv.includes('--json')) {
        process.stdout.write(`${JSON.stringify(inventory, null, 2)}\n`);
    } else {
        for (const area of AREAS) {
            const files = inventory.legacy[area.id] || [];

            process.stdout.write(`${area.id.padEnd(14)} ${String(files.length).padStart(4)}\n`);
        }

        process.stdout.write(
            `${'--- осталось'.padEnd(14)} ${String(remainingBeyondCompatibility().length).padStart(4)}`
            + ` (без списка совместимости)\n`,
        );
    }
}
