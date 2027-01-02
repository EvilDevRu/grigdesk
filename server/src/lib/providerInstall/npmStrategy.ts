import { randomUUID, createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

import type { ProviderLifecycleOperation } from '../../../../shared/chat/providerLifecycleContracts.ts';
import type { ExternalCliInstallation } from './inventoryTypes.ts';
import type { ExternalCliDefinition } from './inventoryTypes.ts';
import {
  runCommand, type PluginCommandRunner, type CommandOwnership, type PluginCommandResult,
} from '../packageInstall/runCommand.ts';
import { helperCommand } from '../runtimePaths.ts';
import {
  InstallEnvironmentError, npmGlobalLayout, npmInstallArgs, npmNodeArguments, type ExternalInstallRuntime,
} from './npmEnvironment.ts';
import { inspectNpmGraph, assertReviewedNpmHooks, type NpmGraphPackage } from './npmGraph.ts';
import reviewed from './npmReviewedHooks.json' with { type: 'json' };
import { treeSnapshot } from './treeSnapshot.ts';
import { windowsNpmAliases, windowsNpmBins, windowsNpmEntry, windowsNpmShim } from './windowsNpmEntry.ts';

export interface NpmStrategyInput {
  providerId: string;
  operation: Exclude<ProviderLifecycleOperation, 'migrate' | 'rollback'>;
  definition: ExternalCliDefinition;
  selected: ExternalCliInstallation | null;
  runtime: ExternalInstallRuntime;
  prefix: string;
  version: string | null;
  scratch: string;
  loginPath?: string;
  allowKimiShimMigration?: boolean;
  run?: PluginCommandRunner;
  signal?: AbortSignal;
}

export interface PreparedNpmStrategy {
  method: 'npm';
  input: NpmStrategyInput;
  directory: string;
  cache: string;
  packageRoot: string;
  alias: string;
  aliasLink: string | null;
  windowsAliases?: string[];
  resourceKey: string;
  version: string | null;
  selectedVersion: string | null;
  graph: {
    relative: string;
    name: string;
    version: string;
    integrity: string;
  }[];
  snapshots: Record<string, string>;
  toolchain: string;
  headers: string | null;
  rehearsal: string | null;
  kimiShims: string[];
  backup: string;
}

const NPM_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * Декларативная установка выполняет postinstall пакета, а тот скачивает ELF
 * с собственным двадцатиминутным бюджетом. npm должен пережить эту загрузку.
 */
const NPM_SCRIPTED_INSTALL_TIMEOUT_MS = 25 * 60 * 1000;

/**
 * Ошибки npm не публикуют stdout: registry и startup могут содержать приватные значения.
 * Наружу передаётся стабильная причина, подробные секреты не сохраняются даже в job tail.
 */
function npmOutput(result: PluginCommandResult): string {
  if (result.timedOut) {
    throw new InstallEnvironmentError('npm_command_timeout', 'Истекло время выполнения команды npm');
  }
  if (result.code !== 0 || result.aborted || result.stdoutTruncated) {
    if (result.stderr?.includes('[MCode] Native SQLite installation failed')) {
      throw new InstallEnvironmentError('sqlite_unverified', 'Не работает модуль SQLite новой копии');
    }

    throw new InstallEnvironmentError('npm_command_failed', 'Команда npm не завершилась успешно');
  }

  return result.stdout.trim();
}

/**
 * Все вызовы используют выбранный пользовательский Node вместе с его npm.
 * До старта отменой управляет запрос, после подтверждения — само задание.
 */
async function npm(input: Pick<NpmStrategyInput, 'runtime' | 'run' | 'signal'>, args: string[],
  env: NodeJS.ProcessEnv = input.runtime.env,
  ownership?: CommandOwnership, timeoutMs = NPM_TIMEOUT_MS): Promise<string> {
  const result = await (input.run ?? runCommand)(input.runtime.node, npmNodeArguments(input.runtime, args), {
    cwd: input.runtime.home,
    env,
    timeoutMs,
    signal: input.signal,
    ownership,
  });

  return npmOutput(result);
}

/**
 * Kimi postinstall ищет Python shims в обоих PATH; обычная операция их менять не вправе.
 * Миграция получает этот список в preview и переносит только подтверждённые файлы.
 */
export async function legacyKimiShims(input: NpmStrategyInput): Promise<string[]> {
  if (input.definition.packageId !== '@moonshot-ai/kimi-code') {
    return [];
  }

  const found: string[] = [];

  const directories = [input.runtime.env.PATH ?? '', input.loginPath ?? '']
    .join(path.delimiter).split(path.delimiter).filter(Boolean);

  for (const directory of directories) {
    const file = await fs.open(path.join(directory, 'kimi'), 'r').catch(() => null);

    if (!file) {
      continue;
    }

    try {
      const bytes = Buffer.alloc(4096);
      const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);

      if (bytes.subarray(0, bytesRead).toString('utf8').includes('kimi_cli')) {
        found.push(path.join(directory, 'kimi'));
      }
    } finally {
      await file.close();
    }
  }

  return [...new Set(found)];
}

/**
 * Обычная операция не запускает известный vendor hook поверх старых Python-копий.
 * Миграция отдельно перечисляет их в preview и не скрывает эффект от человека.
 */
export async function assertNoLegacyKimiShim(input: NpmStrategyInput): Promise<void> {
  if (input.allowKimiShimMigration) {
    return;
  }
  if ((await legacyKimiShims(input)).length) {
    throw new InstallEnvironmentError('installer_side_effect_conflict',
      'Найдена старая Python-копия Kimi; требуется отдельная миграция');
  }
}

/**
 * До npm 12 запрос одного поля возвращал строку, теперь возможен массив.
 * Несколько совпадений, вложенный список и прочие типы не подтверждают поле.
 */
export function npmViewString(output: string): string | null {
  try {
    const raw: unknown = JSON.parse(output);
    const value = Array.isArray(raw) && raw.length === 1 ? raw[0] : raw;

    return typeof value === 'string' ? value : null;
  } catch {
    return null;
  }
}

/**
 * Один процесс читает метаданные всего графа. Список пар передаём файлом,
 * чтобы длина командной строки не зависела от числа и имён пакетов.
 */
async function batchIntegrity(input: Pick<NpmStrategyInput, 'runtime' | 'run' | 'signal'>,
  cache: string, graph: NpmGraphPackage[]): Promise<unknown[] | null> {
  if (graph.length === 1) {
    return null;
  }

  const { runtime, signal } = input;
  const file = path.join(path.dirname(cache), 'npm-graph.json');
  const { args } = helperCommand('npm-graph-integrity', [runtime.npm, cache, file]);
  const pairs = graph.map(({ name, version }) => [name, version]);

  await fs.writeFile(file, JSON.stringify(pairs), { mode: 0o600, flag: 'wx' });

  const command = [...(runtime.npmNodeOptions ?? []), ...args];
  const result = await (input.run ?? runCommand)(runtime.node, command, {
    cwd: runtime.home,
    env: runtime.env,
    timeoutMs: NPM_TIMEOUT_MS,
    signal,
  });

  await fs.unlink(file);

  // Только отсутствие модулей в поставке npm допускает поштучное чтение.
  if (result.code === 78 && !result.aborted && !result.timedOut && !result.stdoutTruncated) {
    return null;
  }

  const output = npmOutput(result);
  let values: unknown;

  try {
    values = JSON.parse(output);
  } catch {
    values = null;
  }

  if (!Array.isArray(values) || values.length !== graph.length) {
    throw new InstallEnvironmentError('npm_graph_invalid', 'Не подтверждены контрольные суммы npm');
  }

  return values;
}

/**
 * Граф фиксирует integrity каждого разрешённого узла, включая optional/transitive пакеты.
 * Точный профиль закрепляет tarball; допуск новой версии по байтам закрепляет integrity в preview.
 */
async function graphIdentity(input: Pick<NpmStrategyInput, 'runtime' | 'run' | 'signal'>,
  cache: string, graph: NpmGraphPackage[], requireExactRoot = false) {
  const result: PreparedNpmStrategy['graph'] = [];
  const values = await batchIntegrity(input, cache, graph);

  for (const [index, entry] of graph.entries()) {
    const value = values ? values[index] : npmViewString(await npm(input, [
      'view', `${entry.name}@${entry.version}`, 'dist.integrity', '--json', '--offline', '--cache', cache,
    ]));

    if (typeof value !== 'string' || !/^sha512-[A-Za-z0-9+/]+=*$/u.test(value)) {
      throw new InstallEnvironmentError('npm_graph_invalid', 'Не подтверждены байты npm-пакета');
    }

    const profile = reviewed.find((item) => item.name === entry.name
      && item.reviewedVersion === entry.version);

    const exactRoot = requireExactRoot && entry.relative === '';
    const checkedHook = profile && (Object.keys(entry.scripts).length || entry.bindingGyp);

    if ((exactRoot || checkedHook) && profile?.integrity !== value) {
      throw new InstallEnvironmentError('installer_strategy_unverified', 'Изменились байты installer hook');
    }

    result.push({
      relative: entry.relative,
      name: entry.name,
      version: entry.version,
      integrity: value,
    });
  }

  return result;
}

/**
 * npm разворачивает кандидат в отдельном prefix с выключенными хуками.
 * Граф и identity проверяются по тем же правилам для группы и обычного lifecycle.
 */
async function inspectNpmCandidate(input: Pick<NpmStrategyInput, 'runtime' | 'run' | 'signal'>, options: {
  directory: string;
  cache: string;
  packageId: string;
  version: string;
  requireExactRoot?: boolean;
}) {
  const { directory, cache, packageId, version, requireExactRoot } = options;
  const prefix = path.join(directory, 'inspection');

  await npm(input, ['install', '--global', '--prefix', prefix, '--cache', cache,
    '--ignore-scripts', '--no-bin-links', '--no-audit', '--no-fund', `${packageId}@${version}`]);

  const inspected = await inspectNpmGraph(path.join(npmGlobalLayout(prefix).modules, packageId));

  if (inspected[0]?.name !== packageId || inspected[0].version !== version) {
    throw new InstallEnvironmentError('npm_graph_invalid', 'Получен другой npm-пакет');
  }

  await assertReviewedNpmHooks(inspected);

  return { inspected, graph: await graphIdentity(input, cache, inspected, requireExactRoot) };
}

/**
 * Любой проверенный binding.gyp может вызвать node-gyp, который не соблюдает npm offline.
 * Заголовки выбранного Node готовятся до preview, в том числе для fallback после prebuild.
 * Отсутствие локальных заголовков закрывает эту strategy вместо скрытой загрузки во время start.
 */
async function prepareHeaders(input: NpmStrategyInput, directory: string,
  graph: NpmGraphPackage[]): Promise<string | null> {
  if (!graph.some((entry) => entry.bindingGyp)) {
    return null;
  }

  const nodeRoot = path.dirname(path.dirname(await fs.realpath(input.runtime.node)));
  const source = path.join(nodeRoot, 'include/node');
  const version = await fs.readFile(path.join(source, 'node_version.h'), 'utf8').catch(() => '');
  const selected = await (input.run ?? runCommand)(input.runtime.node, ['--version'], {
    cwd: input.runtime.home,
    env: input.runtime.env,
    timeoutMs: 15_000,
    signal: input.signal,
  });
  const parts = ['MAJOR', 'MINOR', 'PATCH'].map((key) =>
    new RegExp(`#define NODE_${key}_VERSION\\s+(\\d+)`, 'u').exec(version)?.[1]);

  if (parts.some((part) => !part) || selected.code !== 0
    || selected.stdout.trim() !== `v${parts.join('.')}`) {
    const prebuiltOnly = ['win32', 'darwin'].includes(process.platform) && input.definition.verifySqlite
      && graph.filter((entry) => entry.bindingGyp).every((entry) => entry.name === 'better-sqlite3');

    if (prebuiltOnly) {
      // Не даём node-gyp незаметно скачивать заголовки при отказе prebuild.
      const empty = path.join(directory, 'prebuilt-only');

      await fs.mkdir(empty);

      return empty;
    }

    throw new InstallEnvironmentError('node_headers_unavailable',
      'Для native-зависимости нужны заголовки выбранной версии Node');
  }

  const headers = path.join(directory, 'node-headers');

  await fs.mkdir(path.join(headers, 'include'), { recursive: true, mode: 0o700 });
  await fs.cp(source, path.join(headers, 'include/node'), { recursive: true, dereference: true });

  return headers;
}

/**
 * Тот же граф в чистом каталоге с подготовленным cache доказывает offline bytes.
 * Новое разрешение диапазона или отсутствующая зависимость запрещают preview/start.
 */
async function rehearseNpmStrategy(input: NpmStrategyInput, cache: string, directory: string,
  expected: PreparedNpmStrategy['graph']): Promise<string> {
  const rehearsal = path.join(directory, 'rehearsal');

  await fs.rm(rehearsal, { recursive: true, force: true });
  await npm(input, ['install', '--global', '--prefix', rehearsal, '--cache', cache,
    '--ignore-scripts', '--offline', '--no-audit', '--no-fund',
    `${input.definition.packageId}@${input.version}`]);

  const inspected = await inspectNpmGraph(path.join(npmGlobalLayout(rehearsal).modules,
    input.definition.packageId));
  const same = inspected.length === expected.length && inspected.every((entry, index) => {
    const value = expected[index];

    return value?.relative === entry.relative && value.name === entry.name
      && value.version === entry.version;
  });

  if (!same) {
    throw new InstallEnvironmentError('npm_graph_changed',
      'Offline-прогон выбрал другой граф зависимостей');
  }

  await assertReviewedNpmHooks(inspected);

  return rehearsal;
}

const TOOLCHAIN_ENV = ['npm_config_registry', 'NPM_CONFIG_REGISTRY', 'npm_config_proxy',
  'npm_config_https_proxy', 'npm_config_cafile', 'npm_config_userconfig', 'NPM_CONFIG_USERCONFIG',
  'npm_config_cache', 'npm_config_globalconfig', 'NPM_CONFIG_GLOBALCONFIG'];

/**
 * Toolchain включает выбранные Node/npm, их версии, пользовательский npmrc и registry/proxy/CA.
 * Один symlink npm без этих входов не доказывает, что mutation запустит тот же npm.
 */
async function toolchainIdentity(input: NpmStrategyInput): Promise<string> {
  const nodeReal = await fs.realpath(input.runtime.node).catch(() => input.runtime.node);
  const npmReal = await fs.realpath(input.runtime.npm).catch(() => input.runtime.npm);
  const nodeRoot = path.dirname(path.dirname(nodeReal));
  const nodeHeader = await fs.readFile(path.join(nodeRoot, 'include/node/node_version.h'), 'utf8')
    .catch(() => '');
  const nodeVersion = ['MAJOR', 'MINOR', 'PATCH']
    .map((key) => new RegExp(`#define NODE_${key}_VERSION\\s+(\\d+)`, 'u').exec(nodeHeader)?.[1] ?? '')
    .join('.');
  let npmVersion = '';

  for (const candidate of [npmReal, path.join(path.dirname(npmReal), '..', 'package.json')]) {
    let current = path.dirname(candidate);

    for (let depth = 0; depth < 6 && !npmVersion; depth += 1) {
      const manifest = await fs.readFile(path.join(current, 'package.json'), 'utf8')
        .then((text) => JSON.parse(text) as { name?: unknown; version?: unknown }, () => null);

      if (manifest?.name === 'npm' && typeof manifest.version === 'string') {
        npmVersion = manifest.version;
      }

      current = path.dirname(current);
    }

    if (npmVersion) {
      break;
    }
  }

  const environment = TOOLCHAIN_ENV.map((key) => [key, input.runtime.env[key] ?? ''])
    .sort(([left], [right]) => String(left).localeCompare(String(right)));
  const userconfig = input.runtime.env.npm_config_userconfig
    ?? input.runtime.env.NPM_CONFIG_USERCONFIG ?? path.join(input.runtime.home, '.npmrc');
  const npmrc = userconfig && path.isAbsolute(userconfig)
    ? await treeSnapshot(userconfig).catch(() => 'unreadable') : 'absent';

  return createHash('sha256').update(JSON.stringify({
    nodeVersion,
    npmVersion,
    nodeReal,
    npmReal,
    environment,
    npmrc,
  })).digest('hex');
}

/**
 * Prepare скачивает exact пакет без scripts в приватный inspection-prefix.
 * Пользовательский prefix не меняется, а полный граф и cache связываются с preview.
 * Offline-прогон здесь же доказывает, что start возьмёт те же bytes.
 */
export async function prepareNpmStrategy(input: NpmStrategyInput): Promise<PreparedNpmStrategy> {
  const selected = input.selected;

  if (selected && (selected.source !== 'npm' || !selected.root || !selected.prefix)) {
    if (input.operation === 'install') {
      throw new InstallEnvironmentError('installation_conflict', 'Имя команды занято другой установкой');
    }

    throw new InstallEnvironmentError('exact_reinstall_unsupported',
      'Способ установки этой копии пока не поддерживает автоматическое обслуживание');
  }
  if (input.operation !== 'install' && !selected) {
    throw new InstallEnvironmentError('cli_missing', 'Копия исполнителя не найдена');
  }
  if (input.operation === 'install' && selected?.source === 'npm') {
    throw new InstallEnvironmentError('already_installed', 'Выбранная копия уже установлена');
  }
  if (input.operation !== 'uninstall' && (!input.version
    || !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$/u.test(input.version))) {
    throw new InstallEnvironmentError('version_unavailable', 'Точная версия установки неизвестна');
  }
  if (input.operation === 'reinstall' && input.version !== selected?.version) {
    throw new InstallEnvironmentError('version_unavailable', 'Переустановка должна сохранять версию');
  }

  await assertNoLegacyKimiShim(input);

  const prefix = selected?.prefix ?? input.prefix;
  const { bin, modules } = npmGlobalLayout(prefix);
  const packageRoot = path.join(modules, input.definition.packageId);
  const alias = path.join(bin, input.definition.binName);
  const windows = process.platform === 'win32';
  const aliasStat = windows ? null : await fs.lstat(alias).catch(() => null);

  if (aliasStat && (!aliasStat.isSymbolicLink()
    || !path.resolve(path.dirname(alias), await fs.readlink(alias)).startsWith(packageRoot + path.sep))) {
    throw new InstallEnvironmentError('installation_conflict', 'Имя команды занято другой установкой');
  }
  if (!selected && await fs.lstat(packageRoot).then(() => true, () => false)) {
    throw new InstallEnvironmentError('installation_conflict', 'Каталог пакета уже существует');
  }

  await fs.mkdir(input.scratch, { recursive: true, mode: 0o700 });
  input.signal?.throwIfAborted();

  const directory = await fs.mkdtemp(path.join(input.scratch, 'prepared-'));

  try {
    return await prepareNpmDirectory(input, directory, packageRoot, alias, Boolean(aliasStat));
  } catch (error) {
    await fs.rm(directory, { recursive: true, force: true });

    throw error;
  }
}

/**
 * Только завершённая подготовка передаёт каталог владельцу плана.
 * Проверки между этапами прекращают работу и при отмене вне процесса npm.
 */
async function prepareNpmDirectory(input: NpmStrategyInput, directory: string,
  packageRoot: string, alias: string, hasAlias: boolean): Promise<PreparedNpmStrategy> {
  const selected = input.selected;
  const cache = path.join(directory, 'cache');
  let graph: PreparedNpmStrategy['graph'] = [];
  let headers: string | null = null;
  let rehearsal: string | null = null;

  if (input.operation === 'uninstall') {
    await assertReviewedNpmHooks(await inspectNpmGraph(packageRoot));
  } else {
    const candidate = await inspectNpmCandidate(input, {
      directory,
      cache,
      packageId: input.definition.packageId,
      version: input.version!,
    });
    const { inspected } = candidate;

    input.signal?.throwIfAborted();
    graph = candidate.graph;
    headers = await prepareHeaders(input, directory, inspected);
    rehearsal = await rehearseNpmStrategy(input, cache, directory, graph);
  }

  const windows = process.platform === 'win32';
  const currentBins = windows && selected
    ? await windowsNpmBins(packageRoot, input.definition.packageId) : new Map<string, string>();
  const plannedBins = windows && rehearsal
    ? await windowsNpmBins(path.join(npmGlobalLayout(rehearsal).modules, input.definition.packageId),
      input.definition.packageId) : currentBins;
  const windowsAliases = windows ? await checkWindowsAliases(input, currentBins, plannedBins) : undefined;
  const snapshots: Record<string, string> = {};
  const aliasLink = hasAlias ? await fs.readlink(alias).catch(() => null) : null;

  const files = [
    packageRoot,
    ...(windowsAliases ?? [alias]),
    input.runtime.node,
    input.runtime.npm,
    await fs.realpath(input.runtime.node),
    await fs.realpath(input.runtime.npm),
    cache,
    ...(headers ? [headers] : []),
  ];

  for (const file of files) {
    input.signal?.throwIfAborted();
    snapshots[file] = await treeSnapshot(file);
  }

  const toolchain = await toolchainIdentity(input);
  const kimiShims = input.allowKimiShimMigration ? await legacyKimiShims(input) : [];

  return {
    method: 'npm',
    input,
    directory,
    cache,
    packageRoot,
    alias,
    aliasLink,
    ...(windowsAliases ? { windowsAliases } : {}),
    resourceKey: selected?.resourceKey ?? createHash('sha256')
      .update(JSON.stringify([input.providerId, 'npm', packageRoot,
        input.definition.packageId])).digest('hex'),
    version: input.version,
    selectedVersion: selected?.version ?? null,
    graph,
    snapshots,
    toolchain,
    headers,
    rehearsal,
    kimiShims,
    backup: path.join(path.dirname(packageRoot), `.grigdesk-backup-${randomUUID()}`),
  };
}

/**
 * Все затронутые имена проверяются по старому и новому manifest.
 * Существующий alias допустим только как обёртка выбранного npm-пакета.
 */
async function checkWindowsAliases(input: NpmStrategyInput,
  current: Map<string, string>, planned: Map<string, string>): Promise<string[]> {
  if (!planned.has(input.definition.binName)) {
    throw new InstallEnvironmentError('npm_graph_invalid', 'Пакет не объявляет исполняемый Windows entry');
  }

  const prefix = input.selected?.prefix ?? input.prefix;
  const names = new Set([...current.keys(), ...planned.keys()]);
  const aliases = windowsNpmAliases(prefix, names);

  for (const file of aliases) {
    const stat = await fs.lstat(file).catch((error) => {
      if (error.code !== 'ENOENT') {
        throw error;
      }

      return null;
    });

    if (!stat) {
      continue;
    }

    const entry = current.get(path.basename(file, path.extname(file)));

    if (!entry || !await windowsNpmShim(file, entry)) {
      throw new InstallEnvironmentError('installation_conflict', 'Имя команды занято другой установкой');
    }
  }

  return aliases;
}

/**
 * Start сверяет все подготовленные bytes до первой записи в пользовательскую установку.
 * Даже повреждение вложенной зависимости или cache требует нового preview.
 */
export async function revalidateNpmStrategy(prepared: PreparedNpmStrategy): Promise<void> {
  for (const [file, expected] of Object.entries(prepared.snapshots)) {
    if (await treeSnapshot(file) !== expected) {
      throw new InstallEnvironmentError('preparation_changed', 'Установка изменилась после подготовки');
    }
  }

  if (await toolchainIdentity(prepared.input) !== prepared.toolchain) {
    throw new InstallEnvironmentError('preparation_changed',
      'Node, npm или их настройки изменились после подготовки');
  }

  await assertNoLegacyKimiShim(prepared.input);

  // Полный graph сверяется offline до mutation: новая зависимость не выполнится
  // под старым token-ом и не попадёт в пользовательский prefix.
  if (prepared.input.operation !== 'uninstall') {
    await rehearseNpmStrategy(prepared.input, prepared.cache, prepared.directory, prepared.graph);
  }
}

interface DeclaredNpmStrategy {
  method: 'declared-npm';
  scratch: string;
  runtime: ExternalInstallRuntime;
  prefix: string;
  packageId: string;
  version: string | null;
  binLinks?: boolean;
  signal?: AbortSignal;
}

/**
 * Общий вызов npm для декларативной поставки и проверенного offline-плана.
 * У готовой группы свой контракт проверки результата после завершения npm.
 */
async function mutateNpm(
  input: Omit<DeclaredNpmStrategy, 'method' | 'scratch'> & {
    cache: string;
    run?: PluginCommandRunner;
    method: 'npm' | 'declared-npm';
    timeoutMs?: number;
  },
  env: NodeJS.ProcessEnv, ownership?: CommandOwnership): Promise<void> {
  const common = ['--global', '--prefix', input.prefix, '--cache', input.cache, '--offline'];
  const version = input.version;
  let args: string[];

  if (version === null) {
    args = ['uninstall', ...common, input.packageId];
  } else if (input.method === 'declared-npm') {
    args = [...npmInstallArgs(input.packageId, input.prefix, version),
      '--cache', input.cache, '--offline', '--no-audit', '--no-fund'];
  } else {
    args = ['install', ...common, '--no-audit', '--no-fund', `${input.packageId}@${version}`];
  }

  if (input.binLinks === false) {
    args.push('--no-bin-links');
  }

  await npm(input, args, env, ownership, input.timeoutMs);
}

/**
 * Групповая установка запускает hook из нового offline cache. Точный integrity
 * обязателен для корневого пакета, поскольку группа затем вызывает его launcher.
 */
async function executeDeclaredNpm(prepared: DeclaredNpmStrategy, ownership?: CommandOwnership) {
  if (prepared.version === null) {
    const args = ['uninstall', '-g', prepared.packageId, '--prefix', prepared.prefix, '--ignore-scripts'];

    await npm(prepared, args, prepared.runtime.env, ownership);

    return;
  }

  const directory = await fs.mkdtemp(path.join(prepared.scratch, 'declared-npm-'));
  const cache = path.join(directory, 'cache');

  try {
    await inspectNpmCandidate(prepared, {
      directory,
      cache,
      packageId: prepared.packageId,
      version: prepared.version,
      requireExactRoot: true,
    });
    await mutateNpm({
      ...prepared,
      cache,
      timeoutMs: NPM_SCRIPTED_INSTALL_TIMEOUT_MS,
    }, prepared.runtime.env, ownership);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

/**
 * Мутация использует подготовленный offline cache и штатный npm с включёнными scripts.
 * Repair убирает старое дерево с backup; повтор install поверх повреждения не считается repair.
 */
export async function executeNpmStrategy(prepared: PreparedNpmStrategy | DeclaredNpmStrategy, options: {
  ownership?: CommandOwnership;
  phase(value: 'backup' | 'download-install' | 'version' | 'cleanup'): Promise<void>;
}): Promise<void> {
  if (prepared.method === 'declared-npm') {
    await options.phase('download-install');
    await executeDeclaredNpm(prepared, options.ownership);
    await options.phase('version');

    return;
  }

  const { input, packageRoot, alias, cache } = prepared;
  const prefix = input.selected?.prefix ?? input.prefix;
  const env = { ...input.runtime.env };

  if (prepared.windowsAliases) {
    env.PATH = [prefix, env.PATH ?? ''].join(path.delimiter);
  }

  if (prepared.headers) {
    env.npm_config_nodedir = prepared.headers;
  }

  // npm 12 требует согласия на установочные скрипты. Только для этого запуска
  // берём имена из уже проверенного графа и списка изученных хуков.
  const scripts = new Set(prepared.graph.map((entry) => entry.name)
    .filter((name) => reviewed.some((profile) => profile.name === name)));

  if (scripts.size) {
    env.npm_config_allow_scripts = [...scripts].join(',');
  }

  await options.phase('backup');

  if (input.selected) {
    if (prepared.windowsAliases) {
      await saveWindowsShims(prepared);
    }

    await fs.cp(packageRoot, prepared.backup, {
      recursive: true,
      verbatimSymlinks: true,
      errorOnExist: true,
    });
    await fs.copyFile(path.join(packageRoot, 'package.json'),
      path.join(prepared.directory, 'old-package.json'));
  }

  await options.phase('download-install');

  if (input.operation === 'reinstall') {
    await fs.rm(packageRoot, { recursive: true });

    for (const file of prepared.windowsAliases ?? [alias]) {
      await fs.rm(file, { force: true });
    }
  }

  await mutateNpm({
    ...input,
    method: 'npm',
    packageId: input.definition.packageId,
    prefix,
    version: input.operation === 'uninstall' ? null : prepared.version!,
    cache,
  }, env, options.ownership);
  await options.phase('version');

  if (input.operation === 'uninstall') {
    const paths = [packageRoot, ...(prepared.windowsAliases ?? [alias])];
    const remaining = await Promise.all(paths.map((file) => fs.lstat(file).then(() => true, () => false)));

    if (remaining.some(Boolean)) {
      throw new InstallEnvironmentError('uninstall_unverified', 'Удаление выбранной копии не подтверждено');
    }

    return;
  }

  const installed = await inspectNpmGraph(packageRoot);
  const sameGraph = installed.length === prepared.graph.length && installed.every((entry, index) => {
    const expected = prepared.graph[index];

    return expected?.relative === entry.relative && expected.name === entry.name
      && expected.version === entry.version;
  });

  if (!sameGraph) {
    throw new InstallEnvironmentError('npm_graph_changed', 'Установлен другой граф зависимостей');
  }

  const physical = prepared.windowsAliases
    ? await windowsNpmEntry(packageRoot, input.definition.packageId, input.definition.binName) : alias;

  if (!physical) {
    throw new InstallEnvironmentError('version_unverified', 'Не найден исполняемый файл npm-пакета');
  }

  const entry = process.platform === 'android' ? await fs.realpath(physical) : physical;
  const extension = path.extname(entry).toLowerCase();
  const javaScript = prepared.windowsAliases ? extension !== '.exe'
    : process.platform === 'android' && ['.js', '.cjs', '.mjs'].includes(extension);
  const program = javaScript ? input.runtime.node : physical;
  const args = javaScript ? [physical, '--version'] : ['--version'];
  const probe = await (input.run ?? runCommand)(program, args, {
    cwd: input.runtime.home,
    env: input.runtime.env,
    timeoutMs: 30_000,
    signal: input.signal,
    ownership: options.ownership,
  });

  if (probe.code !== 0 || probe.aborted || probe.timedOut
    || !probe.stdout.includes(prepared.version!)) {
    throw new InstallEnvironmentError('version_unverified', 'Установленная версия не подтверждена');
  }

  if (input.definition.verifySqlite) {
    // Проверяем именно локальную зависимость этой копии с выбранным Node до привязки bin.
    // Для печати версии CLI нативный модуль не нужен. Пользовательская БД не открывается.
    const script = [
      "const Database = require('./node_modules/better-sqlite3');",
      "const db = new Database(':memory:');",
      "if (db.prepare('SELECT 1 AS ok').get().ok !== 1) process.exitCode = 1;",
      'db.close();',
    ].join('\n');
    const check = await (input.run ?? runCommand)(input.runtime.node, ['--eval', script], {
      cwd: packageRoot,
      env: input.runtime.env,
      timeoutMs: 30_000,
      signal: input.signal,
      ownership: options.ownership,
    });

    if (check.code !== 0 || check.aborted || check.timedOut) {
      throw new InstallEnvironmentError('sqlite_unverified', 'Не работает модуль SQLite новой копии');
    }
  }
}

/**
 * Прерванная замена восстанавливается только из собственного backup после сверки.
 * Новая копия уже может быть рабочей, поэтому вызывающий решает, нужен ли restore.
 */
export async function restoreNpmStrategy(prepared: PreparedNpmStrategy):
  Promise<'restored' | 'unavailable'> {
  const backup = await fs.lstat(prepared.backup).catch(() => null);

  if (!backup?.isDirectory() || !prepared.selectedVersion) {
    return 'unavailable';
  }

  const old = await fs.readFile(path.join(prepared.directory, 'old-package.json'), 'utf8')
    .then((text) => JSON.parse(text) as { name?: unknown; version?: unknown }, () => null);

  if (old?.name !== prepared.input.definition.packageId
    || old.version !== prepared.selectedVersion) {
    return 'unavailable';
  }

  await fs.rm(prepared.packageRoot, { recursive: true, force: true });
  await fs.cp(prepared.backup, prepared.packageRoot, {
    recursive: true,
    verbatimSymlinks: true,
    errorOnExist: true,
  });

  if (prepared.windowsAliases) {
    await restoreWindowsNpmShims(prepared.windowsAliases, prepared.backup + '-shims');
  } else {
    await fs.rm(prepared.alias, { force: true });

    if (prepared.aliasLink !== null) {
      await fs.symlink(prepared.aliasLink, prepared.alias);
    }
  }

  const manifest = await fs.readFile(path.join(prepared.packageRoot, 'package.json'), 'utf8')
    .then((text) => JSON.parse(text) as { name?: unknown; version?: unknown }, () => null);

  return manifest?.name === prepared.input.definition.packageId
    && manifest.version === prepared.selectedVersion ? 'restored' : 'unavailable';
}

/**
 * Windows bin-links — обычные файлы рядом с node_modules.
 * Журнал сохраняет оригиналы до первой мутации, включая факт отсутствия.
 */
async function saveWindowsShims(prepared: PreparedNpmStrategy): Promise<void> {
  const directory = prepared.backup + '-shims';

  await fs.mkdir(directory);

  for (const file of prepared.windowsAliases ?? []) {
    await fs.copyFile(file, path.join(directory, path.basename(file))).catch((error) => {
      if (error.code !== 'ENOENT') {
        throw error;
      }
    });
  }
}

/**
 * Восстанавливаем только перечисленные в плане имена. Неизвестный снимок
 * не подтверждает восстановление, а значит оставляет журнал для повтора.
 */
export async function restoreWindowsNpmShims(aliases: string[], directory: string): Promise<void> {
  if (!await fs.stat(directory).then((stat) => stat.isDirectory(), () => false)) {
    throw new InstallEnvironmentError('lifecycle_recovery_required', 'Не найдена резервная копия команд npm');
  }

  for (const file of aliases) {
    await fs.copyFile(path.join(directory, path.basename(file)), file).catch(async (error) => {
      if (error.code !== 'ENOENT') {
        throw error;
      }

      await fs.rm(file, { force: true });
    });
  }
}
