import { execFile } from 'node:child_process';
import { constants, promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

import { shellQuote } from '../../../../shared/lib/shellQuote.ts';
import type { ProviderInstallNotice } from '../../../../shared/chat/providerInstallContracts.ts';

/**
 * Внешний CLI ставится в пользовательский npm-prefix, а не в папку данных.
 * D — папка данных, I — каталог установки, R — корень дерева/комплекта.
 * Значения передаются вызывающим: сервис берёт их из config/runtime API,
 * а тесты задают собственные временные корни.
 */
export interface InstallRoots {
  dataHome: string;
  installationRoot: string;
  runtimeRoot: string;
}

/**
 * PATH независимого Bash-запуска фиксирован для Linux: в нём нет ни папок
 * GrigDesk, ни выбранного Node, ни обнаруженных сервером nvm-каталогов.
 * Тот же baseline служит стенду, где внешние Node и npm созданы явно.
 */
export const EXTERNAL_BASELINE_PATH = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';

export interface ExternalInstallRuntime {
  npm: string;
  node: string;
  npmNodeOptions?: string[];
  env: Record<string, string>;
  home: string;
  packaged?: boolean;
}

export interface PrefixSelection {
  prefix: string;
  fallback: boolean;
  warnings: ProviderInstallNotice[];
}

/**
 * Отказ окружения npm называет причину кодом и не несёт значений переменных.
 * Сообщение уходит в журнал и окно, поэтому секреты и содержимое npmrc в нём
 * не интерполируются.
 */
export class InstallEnvironmentError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'InstallEnvironmentError';
    this.code = code;
  }
}

const NPM_PREFIX_ENV = 'npm_config_prefix';
const NPM_PREFIX_ENV_UPPER = 'NPM_CONFIG_PREFIX';
const PROTECTED_PREFIX = ['state', 'npm-global'];

const isInside = (target: string, root: string): boolean => {
  const relative = path.relative(root, target);

  return relative === '' || !path.isAbsolute(relative) && relative !== '..'
    && !relative.startsWith('..' + path.sep);
};

const insideRoots = (target: string, roots: InstallRoots): boolean =>
  isInside(target, roots.dataHome) || isInside(target, roots.installationRoot)
  || isInside(target, roots.runtimeRoot);

const absolutePath = (value: string | undefined): string | null =>
  typeof value === 'string' && path.isAbsolute(value) ? path.resolve(value) : null;

/**
 * Копия окружения снимает защитный prefix папки данных и оставляет пользовательские
 * registry/proxy/CA/cache/userconfig. Нижняя форма ключа приоритетнее верхней;
 * после подготовки в env остаётся ровно одна каноническая форма.
 */
export function externalNpmEnvironment(input: {
  env: NodeJS.ProcessEnv;
  roots: InstallRoots;
  home: string;
}): Record<string, string> {
  const env: Record<string, string> = Object.fromEntries(Object.entries(input.env)
    .filter((entry): entry is [string, string] => entry[1] !== undefined));
  const prepared = [env[NPM_PREFIX_ENV], env[NPM_PREFIX_ENV_UPPER]]
    .find((value) => value !== undefined);

  delete env[NPM_PREFIX_ENV];
  delete env[NPM_PREFIX_ENV_UPPER];

  const value = typeof prepared === 'string' ? prepared.trim() : '';

  if (!value) {
    return env;
  }
  if (!path.isAbsolute(value)) {
    throw new InstallEnvironmentError('npm_prefix_invalid',
      'Prefix npm из окружения должен быть абсолютным путём');
  }

  const resolved = path.resolve(value);
  const protectedPrefix = path.resolve(path.join(input.roots.dataHome, ...PROTECTED_PREFIX));

  // Защитный prefix GrigDesk снимается явной политикой: для этой операции он лишний.
  if (resolved === protectedPrefix) {
    return env;
  }
  if (insideRoots(resolved, input.roots)) {
    throw new InstallEnvironmentError('npm_prefix_invalid',
      'Prefix npm из окружения указывает внутрь каталогов GrigDesk');
  }

  env[NPM_PREFIX_ENV] = resolved;

  return env;
}

/**
 * Исполняемый файл внешней команды проверяется по realpath: ссылка из пользовательского
 * bin в комплект GrigDesk не делает её внешней. Пропуск каталога не является отказом —
 * следующий кандидат PATH может оказаться настоящим.
 */
async function externalExecutable(name: string, env: Record<string, string>,
  roots: InstallRoots): Promise<string | null> {
  for (const directory of (env.PATH ?? '').split(path.delimiter)) {
    if (!path.isAbsolute(directory) || insideRoots(directory, roots)) {
      continue;
    }

    const candidate = path.join(directory, name);

    if (!await fs.stat(candidate).then((stat) => stat.isFile(), () => false)
      || !await fs.access(candidate, constants.X_OK).then(() => true, () => false)) {
      continue;
    }

    const physical = await fs.realpath(candidate).catch(() => null);

    if (!physical || insideRoots(physical, roots)) {
      continue;
    }

    return candidate;
  }

  return null;
}

/**
 * Операция закрепляет ровно одну пару внешних Node и npm: npm — скрипт с `env node`,
 * поэтому каталог выбранного Node ставится первым в PATH только окружения установщика.
 * Глобальный PATH сервера и его npm при этом не меняются.
 */
export async function resolveExternalRuntime(input: {
  env: NodeJS.ProcessEnv;
  roots: InstallRoots;
  home: string;
}): Promise<ExternalInstallRuntime> {
  const env = externalNpmEnvironment(input);
  // На Android npm — JS из серверного архива. Исполняется только Node из APK.
  // Общий prefix вынесен из runtime и папки данных, чтобы переживать обновление.
  if (process.platform === 'android') {
    const cli = path.join(input.roots.runtimeRoot, 'npm/bin/npm-cli.js');

    if (!await fs.stat(cli).then((stat) => stat.isFile(), () => false)) {
      throw new InstallEnvironmentError('npm_missing', 'В архиве сервера отсутствует npm');
    }

    env.npm_config_prefix = userInstallPrefix(input.home, env);
    env.npm_config_script_shell = '/system/bin/sh';

    return {
      node: process.execPath,
      npm: cli,
      env: runtimePath(env, process.execPath),
      home: input.home,
      packaged: true,
    };
  }

  const windows = process.platform === 'win32';
  const node = await externalExecutable(windows ? 'node.exe' : 'node', env, input.roots);
  const npm = windows ? await windowsNpm(env, input.roots, node)
    : await externalExecutable('npm', env, input.roots);

  if ((windows || process.platform === 'darwin') && (!npm || !node)) {
    const root = path.join(input.roots.runtimeRoot, 'runtime/node');
    const bundledNode = path.join(root, windows ? 'bin/node.exe' : 'bin/node');
    const bundledNpm = path.join(npmGlobalLayout(root).modules, 'npm/bin/npm-cli.js');

    if (await Promise.all([bundledNode, bundledNpm].map((file) =>
      fs.stat(file).then((stat) => stat.isFile(), () => false))).then((files) => files.every(Boolean))) {
      return {
        node: bundledNode,
        npm: bundledNpm,
        home: input.home,
        env: runtimePath(env, bundledNode),
        packaged: true,
      };
    }
  }

  if (!npm) {
    throw new InstallEnvironmentError('npm_missing',
      'В пользовательском PATH нет исполняемого внешнего npm');
  }

  if (!node) {
    throw new InstallEnvironmentError('npm_runtime_missing',
      'В пользовательском PATH нет исполняемого внешнего Node');
  }

  return {
    npm,
    node,
    env: runtimePath(env, node),
    home: input.home,
  };
}

/**
 * Windows npm.cmd выполняет строковую оболочку. Берём физический JS entry
 * из штатной раскладки Node или npm, включая установку через пользовательский prefix.
 */
async function windowsNpm(env: Record<string, string>, roots: InstallRoots, node: string | null) {
  const preferred = node ? path.dirname(node) : '';
  const ordered = [preferred, ...(env.PATH ?? '').split(path.delimiter)];

  for (const directory of new Set(ordered)) {
    const file = await externalExecutable('node_modules/npm/bin/npm-cli.js', {
      PATH: directory,
    }, roots);

    if (file) {
      return file;
    }
  }

  return null;
}

/**
 * Скрипты npm используют тот же Node, что подготовил граф. Меняем PATH
 * только в окружении дочерней команды, оставляя исходный PATH сервера.
 */
function runtimePath(env: Record<string, string>, node: string) {
  const directory = path.dirname(node);
  const entries = (env.PATH ?? '').split(path.delimiter)
    .filter((entry) => entry && path.relative(entry, directory) !== '');

  return { ...env, PATH: [directory, ...entries].join(path.delimiter) };
}

/** Глобальные каталоги npm зависят от ОС. Тот же расчёт используется
 * при проверке prefix, подготовке пакета и чтении установленной копии.
 */
export function npmGlobalLayout(prefix: string, platform = process.platform) {
  return platform === 'win32'
    ? { modules: path.join(prefix, 'node_modules'), bin: prefix }
    : { modules: path.join(prefix, 'lib/node_modules'), bin: path.join(prefix, 'bin') };
}

const execute = promisify(execFile);
const NETWORK_ATTEMPT_TIMEOUT_FLAG = '--network-family-autoselection-attempt-timeout';

/**
 * При медленном маршруте попытка TCP может занять больше стандартных 250 мс.
 * Фиксированный флаг передаётся только npm и только с поддерживающим его Node.
 */
export async function resolveNpmNodeOptions(runtime: ExternalInstallRuntime,
  signal?: AbortSignal): Promise<string[]> {
  const probe = `process.allowedNodeEnvironmentFlags?.has('${NETWORK_ATTEMPT_TIMEOUT_FLAG}')`;
  const { stdout } = await execute(runtime.node, ['-p', probe], {
    cwd: runtime.home,
    env: runtime.env,
    timeout: 5_000,
    maxBuffer: 64 * 1024,
    signal,
  }).catch(() => ({ stdout: '' }));

  signal?.throwIfAborted();

  return stdout.trim() === 'true' ? [`${NETWORK_ATTEMPT_TIMEOUT_FLAG}=2000`] : [];
}

/**
 * Флаги относятся к выбранному Node, поэтому располагаются перед путём к npm.
 * Аргументы команды npm остаются после скрипта и не разбираются как флаги Node.
 */
export function npmNodeArguments(runtime: ExternalInstallRuntime, args: string[]): string[] {
  return [...(runtime.npmNodeOptions ?? []), runtime.npm, ...args];
}

// Формат stdout у npm prefix предназначен для терминала. Новые npm маскируют
// UUID в пути. Берём только свойство globalPrefix из той же конфигурации.
const NPM_PREFIX_PROBE = [
  "const {createRequire} = require('node:module');",
  "const path = require('node:path');",
  'const cli = process.argv[1];',
  'const load = createRequire(cli);',
  "const Config = load('@npmcli/config');",
  "const definitions = load('@npmcli/config/lib/definitions');",
  'const npmPath = path.dirname(path.dirname(cli));',
  "const argv = [process.execPath, cli, 'prefix', '--global'];",
  'const config = new Config({...definitions, npmPath, argv});',
  'config.load().then(() => process.stdout.write(JSON.stringify(config.globalPrefix)));',
].join('\n');

/**
 * Effective global prefix узнаётся тем же внешним npm из безопасного cwd вне проекта.
 * Происхождение значения по одному ответу не выводится: политика применяется к нему.
 */
export async function readGlobalPrefix(runtime: ExternalInstallRuntime, options: {
  cwd: string;
  timeoutMs: number;
  signal?: AbortSignal;
}): Promise<string> {
  const physical = await fs.realpath(runtime.npm).catch(() => runtime.npm);
  const direct = process.platform === 'win32' || runtime.packaged
    || path.basename(physical) === 'npm-cli.js' && path.basename(path.dirname(physical)) === 'bin';
  const command = direct ? runtime.node : runtime.npm;
  const args = direct ? ['--eval', NPM_PREFIX_PROBE, physical] : ['prefix', '-g'];
  const { stdout } = await execute(command, args, {
    cwd: options.cwd,
    env: runtime.env,
    timeout: options.timeoutMs,
    maxBuffer: 64 * 1024,
    signal: options.signal,
  });

  const prefix: unknown = direct ? JSON.parse(stdout) : stdout.trim();

  if (typeof prefix !== 'string' || prefix.includes('\0')) {
    throw new InstallEnvironmentError('npm_prefix_invalid', 'npm вернул недопустимый prefix');
  }

  const desktop = ['win32', 'darwin'].includes(process.platform);
  const defaultNodePrefix = process.platform === 'win32' ? path.dirname(runtime.node)
    : path.dirname(path.dirname(runtime.node));

  if (desktop && (runtime.packaged || process.platform === 'win32')
    && !runtime.env.npm_config_prefix && path.isAbsolute(prefix)
    && path.relative(defaultNodePrefix, prefix) === '') {
    return userInstallPrefix(runtime.home, runtime.env);
  }

  return prefix;
}

interface ResolvedTarget {
  path: string;
  ancestor: string;
  exists: boolean;
  internal: boolean;
}

/**
 * Путь проверяется по физическому расположению: для отсутствующей цели берётся
 * realpath ближайшего существующего родителя и оставшиеся компоненты. Ссылка
 * посреди пути, ведущая в D/I/R, не даёт обойти запрет внутренних каталогов.
 */
async function resolveTarget(target: string, roots: InstallRoots): Promise<ResolvedTarget> {
  const requested = path.resolve(target);
  let current = requested;
  const rest: string[] = [];

  for (let depth = 0; depth < 64; depth += 1) {
    try {
      const physical = await fs.realpath(current);
      const full = rest.length ? path.join(physical, ...rest) : physical;

      return {
        path: full,
        ancestor: physical,
        exists: rest.length === 0,
        internal: insideRoots(full, roots),
      };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;

      if (code !== 'ENOENT' && code !== 'ENOTDIR' && code !== 'ELOOP') {
        throw error;
      }

      const parent = path.dirname(current);

      if (parent === current) {
        return {
          path: requested,
          ancestor: parent,
          exists: false,
          internal: false,
        };
      }

      rest.unshift(path.basename(current));
      current = parent;
    }
  }

  return {
    path: requested,
    ancestor: path.parse(requested).root,
    exists: false,
    internal: false,
  };
}

const writableDirectory = async (target: string): Promise<boolean> =>
  await fs.stat(target).then((stat) => stat.isDirectory(), () => false)
  && await fs.access(target, constants.W_OK | constants.X_OK).then(() => true, () => false);

/**
 * Каталог установки проверяется вместе с bin, lib/node_modules и целью пакета.
 * Папки при подготовке не создаются: проверяется только ближайший существующий родитель.
 */
async function targetWritable(target: string, roots: InstallRoots):
  Promise<'ok' | 'invalid' | 'unwritable'> {
  const resolved = await resolveTarget(target, roots);

  if (resolved.internal) {
    return 'invalid';
  }

  const candidate = resolved.exists ? resolved.path : resolved.ancestor;

  return await writableDirectory(candidate) ? 'ok' : 'unwritable';
}

/**
 * Проверка цели установки отвечает одним из трёх исходов: каталог годится,
 * он внутренний для GrigDesk или в него нельзя писать. Значения путей остаются
 * данными вызывающего, а сообщение называет только причину.
 */
async function validatePrefix(prefix: string, input: {
  roots: InstallRoots;
  packageId: string;
}): Promise<'ok' | 'invalid' | 'unwritable'> {
  const resolved = absolutePath(prefix);

  if (!resolved) {
    return 'invalid';
  }

  const { bin, modules } = npmGlobalLayout(resolved);
  const targets = [resolved, bin, modules, path.join(modules, input.packageId)];

  for (const target of targets) {
    const result = await targetWritable(target, input.roots);

    if (result !== 'ok') {
      return result;
    }
  }

  return 'ok';
}

/**
 * Копия внутри версии nvm исчезает из PATH при смене Node: это предупреждение,
 * а не отказ. Значение nvm default при установке не меняется.
 */
function nvmScoped(prefix: string, home: string, env: NodeJS.ProcessEnv): boolean {
  const nvmRoot = absolutePath(env.NVM_DIR) ?? path.join(path.resolve(home), '.nvm');
  const versions = path.join(nvmRoot, 'versions', 'node');

  return isInside(prefix, versions) && path.resolve(prefix) !== path.resolve(versions);
}

/**
 * Пользовательские каталоги доступны через обычное окружение desktop.
 * На Windows используем штатную раскладку npm в roaming home.
 */
function userInstallPrefix(home: string, env: NodeJS.ProcessEnv): string {
  if (process.platform === 'win32') {
    const roaming = env.APPDATA && path.isAbsolute(env.APPDATA)
      ? env.APPDATA : path.join(home, 'AppData/Roaming');

    return path.join(roaming, 'npm');
  }

  return path.join(path.resolve(home), '.local');
}

/**
 * Политика одна для любого происхождения effective prefix: внешний writable P
 * используется как есть, недоступный P даёт заранее выбранный `HOME/.local`,
 * внутренний или относительный P — отказ. Fallback проверяется тем же правилом
 * и не меняется после начала установки.
 */
export async function selectInstallPrefix(input: {
  runtime: ExternalInstallRuntime;
  roots: InstallRoots;
  packageId: string;
  home: string;
  requested?: string | null;
  cwd?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<PrefixSelection> {
  const effective = input.requested ?? await readGlobalPrefix(input.runtime, {
    cwd: input.cwd ?? input.home,
    timeoutMs: input.timeoutMs ?? 10_000,
    signal: input.signal,
  });
  const normalized = typeof effective === 'string' ? effective.trim() : '';
  const warnings: ProviderInstallNotice[] = [];
  const primary = await validatePrefix(normalized, input);

  if (primary === 'invalid') {
    throw new InstallEnvironmentError('npm_prefix_invalid',
      'npm вернул недопустимый внешний prefix для установки CLI');
  }
  if (primary === 'ok') {
    const prefix = path.resolve(normalized);

    if (nvmScoped(prefix, input.home, input.runtime.env)) {
      warnings.push({
        code: 'npm_prefix_nvm_scoped',
        message: 'Каталог установки относится к версии Node из nvm и исчезнет из PATH при её смене',
      });
    }

    return {
      prefix,
      fallback: false,
      warnings,
    };
  }

  const fallback = userInstallPrefix(input.home, input.runtime.env);
  const fallbackState = path.resolve(fallback) === path.resolve(normalized)
    ? 'unwritable' : await validatePrefix(fallback, input);

  if (fallbackState !== 'ok') {
    throw new InstallEnvironmentError('npm_prefix_unwritable',
      'Ни npm-prefix, ни пользовательский ~/.local недоступны для записи');
  }

  return {
    prefix: fallback,
    fallback: true,
    warnings,
  };
}

/**
 * JavaScript проверяется выбранным внешним Node, нативный Linux ELF — прямым запуском.
 * Формат определяется по первым байтам: npm-bin может называться .exe и на Linux.
 */
export async function externalVersion(runtime: ExternalInstallRuntime, binary: string):
  Promise<string | null> {
  try {
    const handle = await fs.open(binary, 'r');
    const magic = Buffer.alloc(4);

    try {
      await handle.read(magic, 0, magic.length, 0);
    } finally {
      await handle.close();
    }

    const native = magic.equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]));
    const { stdout } = await execute(native ? binary : runtime.node,
      native ? ['--version'] : [binary, '--version'], {
        cwd: runtime.home,
        env: runtime.env,
        timeout: 30_000,
        maxBuffer: 64 * 1024,
      });

    return stdout.trim() || null;
  } catch {
    return null;
  }
}

/**
 * Обычный пакет ставится как `<имя>@latest`. Локальный путь или file:-спецификация
 * устанавливаются как есть: так офлайн-стенд доказывает настоящую npm-границу,
 * не получая production-переключателя подмены пакета из HTTP.
 */
export function npmPackageSpec(packageId: string): string {
  return packageId.startsWith('/') || packageId.startsWith('./') || packageId.startsWith('../')
    || packageId.startsWith('file:') ? packageId : `${packageId}@latest`;
}

/**
 * Аргументы установки всегда несут явный prefix, поэтому npm не может выбрать
 * другой глобальный каталог из окружения или собственного config.
 */
export function npmInstallArgs(packageId: string, prefix: string, version?: string): string[] {
  const spec = version ? `${packageId}@${version}` : npmPackageSpec(packageId);

  return ['i', '-g', spec, '--prefix', prefix];
}

/**
 * Команда preview эквивалентна argv: тот же пакет, явный prefix и POSIX-quoting.
 * Она показывается человеку и не является источником argv или окружения процесса.
 */
export function npmInstallCommandText(executable: string, packageId: string, prefix: string): string {
  return [shellQuote(executable), 'i', '-g', shellQuote(npmPackageSpec(packageId)),
    '--prefix', shellQuote(prefix)].join(' ');
}
