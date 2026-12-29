// Контракт запуска читает топологию профиля и проверяет поля формы или CLI.
// Движок получает только явно подготовленные и проверенные аргументы.
import { execFile } from 'node:child_process';
import path from 'node:path';

import { PROFILE_RE } from './profiles.ts';

// Исходник, рабочая копия и целевая ветка одного репозитория профиля.
export interface LaunchRepository {
  name: string;
  source: string;
  workspace: string;
  targetBranch: string;
}

// Контракт запуска профиля: топология репозиториев и разрешённые действия доставки.
export interface LaunchProfileContract {
  repositories: LaunchRepository[];
  deliveryActions: string[];
}

// Пути и корни, без которых profile.sh не прочитать.
export interface LaunchConfig {
  profilesDir: string;
  factoryHome: string;
}

// Проверенный ввод формы запуска: ровно то, что уедет движку явными аргументами.
export interface NormalizedLaunchInputs {
  deliveryTargets: string[];
  taskComment: boolean;
  instrumentationFiles: string[];
  diagnosisKind: string;
  diagnosisSignal: string;
}

const RECORD_SEPARATOR = '\x1e';
const TASK_RE = /^[1-9][0-9]{0,18}$/;
export const REPOSITORY_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const BRANCH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,254}$/;
const DIAGNOSIS_KINDS = new Set(['functional', 'performance', 'data', 'integration']);
// Дополнительные действия доставки, которые профиль может разрешить прогону. Словарь
// принадлежит движку (factory-context DELIVERY_ACTIONS минус обязательная для publish
// тройка commit/push/pull-request); здесь он продублирован fail-closed, чтобы профиль
// не смог закрепить в immutable contract попытки действие, которого движок не знает.
const OPTIONAL_DELIVERY_ACTIONS = new Set(['task-comment']);

// profile.sh — trusted executable configuration, которую всё равно source-ит factory.
// Аргументы идут позиционно, а не интерполируются в shell source.
const READ_PROFILE_SCRIPT = String.raw`
source "$1" >/dev/null 2>&1 || exit 1
declare -F profile_repositories >/dev/null || exit 2
repositories=$(profile_repositories "$2") || exit 3
delivery=""
if declare -F profile_delivery_targets >/dev/null; then
  delivery=$(profile_delivery_targets "$2") || exit 4
fi
delivery_actions=""
if declare -F profile_delivery_actions >/dev/null; then
  delivery_actions=$(profile_delivery_actions "$2") || exit 5
fi
printf '%s\036%s\036%s' "$repositories" "$delivery" "$delivery_actions"
`;

export class FactoryLaunchContractError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FactoryLaunchContractError';
  }
}

function fail(message: string): never {
  throw new FactoryLaunchContractError(message);
}

function outputLines(raw: string | undefined, label: string): string[] {
  if (!raw) return [];
  if (raw.includes('\r') || raw.includes('\0')) fail(`${label}: недопустимые управляющие символы`);
  const lines = raw.split('\n');
  if (lines.some((line) => !line)) fail(`${label}: пустая строка`);
  return lines;
}

function validBranch(branch: string | undefined): boolean {
  if (typeof branch !== 'string') return false;

  return BRANCH_RE.test(branch)
    && !branch.includes('..')
    && !branch.includes('//')
    && !branch.includes('@{')
    && !branch.endsWith('/')
    && !branch.endsWith('.')
    && !branch.endsWith('.lock');
}

/**
 * Читает generic repository topology и целевые ветки GrigDesk из профиля.
 * `profile_delivery_targets` не ослабляет engine contract: сервер передаёт каждую
 * настроенную ветку движку явным `--delivery-target`, но браузер их не выбирает.
 * Опциональный `profile_delivery_actions` (по строке на действие) решает, какие
 * дополнительные действия доставки разрешены publish-прогону; без хука разрешена
 * только обязательная тройка commit/push/pull-request.
 */
export async function loadFactoryLaunchProfile(
  config: LaunchConfig,
  profile: string,
  task: string | number,
): Promise<LaunchProfileContract> {
  profile = String(profile || '');
  task = String(task || '');
  if (!PROFILE_RE.test(profile) || !TASK_RE.test(task)) {
    fail('профиль или номер задачи имеют неверный формат');
  }
  const profileFile = path.join(config.profilesDir, profile, 'profile.sh');
  const stdout = await new Promise<string>((resolve, reject) => {
    execFile('bash', ['--noprofile', '--norc', '-c', READ_PROFILE_SCRIPT,
      'factory-launch-profile', profileFile, task], {
      env: {
        ...process.env,
        FACTORY_HOME: config.factoryHome,
        FACTORY_PROFILES_DIR: config.profilesDir,
      },
      timeout: 10_000,
      maxBuffer: 256 * 1024,
      encoding: 'utf8',
    }, (error, output) => {
      if (error) reject(new FactoryLaunchContractError(
        `profile.sh не отдал topology запуска (код ${typeof error.code === 'number' ? error.code : 1})`,
      ));
      else resolve(String(output || ''));
    });
  });

  const sections = stdout.split(RECORD_SEPARATOR);

  if (sections.length !== 3) {
    fail('profile.sh вернул неоднозначный launch contract');
  }

  const [repositoriesRaw, targetsRaw, deliveryActionsRaw] = sections;
  const deliveryActions: string[] = [];
  for (const action of outputLines(deliveryActionsRaw, 'profile_delivery_actions')) {
    if (!OPTIONAL_DELIVERY_ACTIONS.has(action) || deliveryActions.includes(action)) {
      fail(`profile_delivery_actions: неизвестное или повторное действие ${action}`);
    }
    deliveryActions.push(action);
  }
  deliveryActions.sort();
  const repositories: LaunchRepository[] = [];
  const names = new Set<string>();
  for (const line of outputLines(repositoriesRaw, 'profile_repositories')) {
    const fields = line.split('\t');
    if (fields.length !== 3) fail('profile_repositories: ожидалось имя<TAB>source<TAB>workspace');
    const [name = '', source = '', workspace = ''] = fields;
    if (!REPOSITORY_RE.test(name) || names.has(name)
        || !path.isAbsolute(source) || !path.isAbsolute(workspace)
        || /[\n\t]/.test(source) || /[\n\t]/.test(workspace)) {
      fail('profile_repositories: небезопасная или повторная запись');
    }
    names.add(name);
    repositories.push({
      name,
      source,
      workspace,
      targetBranch: '',
    });
  }
  if (repositories.length < 1 || repositories.length > 16) {
    fail('profile_repositories: требуется от 1 до 16 репозиториев');
  }

  const targets = new Map<string, string>();
  for (const line of outputLines(targetsRaw, 'profile_delivery_targets')) {
    const fields = line.split('\t');
    if (fields.length !== 2) fail('profile_delivery_targets: ожидалось имя<TAB>ветка');
    const [name = '', branch = ''] = fields;
    if (!names.has(name) || targets.has(name) || !validBranch(branch)) {
      fail('profile_delivery_targets: неизвестный repo, повтор или неверная ветка');
    }
    targets.set(name, branch);
  }

  return {
    repositories: repositories.map((repo) => ({
      ...repo,
      targetBranch: targets.get(repo.name) || '',
    })),
    deliveryActions,
  };
}

function parseDeliveryTargets(values: unknown, repositoryNames: Set<string>): Map<string, string> {
  if (!Array.isArray(values) || values.length > 16) {
    fail('deliveryTargets должен быть массивом не более чем из 16 строк repo=branch');
  }
  const parsed = new Map<string, string>();
  for (const value of values) {
    if (typeof value !== 'string' || value.split('=').length !== 2
        || /[\n\t]/.test(value)) {
      fail('delivery target: ожидалось repo=branch');
    }
    const separator = value.indexOf('=');
    const name = value.slice(0, separator);
    const branch = value.slice(separator + 1);
    if (!repositoryNames.has(name) || parsed.has(name) || !validBranch(branch)) {
      fail('delivery target: неизвестный repo, повтор или неверная ветка');
    }
    parsed.set(name, branch);
  }
  return parsed;
}

function parseInstrumentationFile(value: unknown, repositoryNames: Set<string>): string {
  if (typeof value !== 'string' || value.length > 4096
      || !value.includes(':') || /[\n\t\\]/.test(value)) {
    fail('instrumentation file: ожидалось repo:relative/path');
  }
  const separator = value.indexOf(':');
  const name = value.slice(0, separator);
  const relative = value.slice(separator + 1);
  const parts = relative.split('/');
  if (!repositoryNames.has(name) || !relative || relative.startsWith('/')
      || relative.endsWith('/') || parts.some((part) => !part || part === '.' || part === '..')
      || parts.some((part) => part === '.git' || part === '.slot'
        || part === '.env' || part.startsWith('.env.'))) {
    fail('instrumentation file: путь вне разрешённого repository scope');
  }
  return `${name}:${relative}`;
}

/**
 * Scope-контракт выводится из опубликованной машины, а не из route id.
 * `instrument` держит одну явную транзакцию до `proof`; прочие исторические
 * transactional-write узлы используют scope, полученный движком из текущего diff.
 */
export function routeInstrumentationMode(
  route: { nodes?: unknown } | null | undefined,
): 'explicit' | 'derived' | 'disabled' {
  if (!route || !Array.isArray(route.nodes)) fail('route instrumentation topology недоступна');
  const transactional = (route.nodes as Array<{
    id?: string;
    policy?: { filesystem?: string };
  } | null>).filter((node) => node?.policy?.filesystem === 'transactional-write');
  if (transactional.some((node) => node?.id === 'instrument')) return 'explicit';
  return transactional.length ? 'derived' : 'disabled';
}

/** Проверка request body до ticket, git refresh, slot reservation и provisioning. */
export function normalizeFactoryLaunchInputs({
  deliveryMode,
  instrumentationMode,
  repositories,
  deliveryTargets = [],
  instrumentationFiles = [],
  diagnosisKind = '',
  diagnosisSignal = '',
  profileDeliveryActions = [],
}: {
  deliveryMode: string;
  instrumentationMode: string;
  repositories: LaunchRepository[] | null | undefined;
  deliveryTargets?: unknown;
  instrumentationFiles?: unknown;
  diagnosisKind?: unknown;
  diagnosisSignal?: unknown;
  profileDeliveryActions?: readonly string[];
}): NormalizedLaunchInputs {
  if (!['publish', 'disabled'].includes(deliveryMode)) fail('маршрут не объявил delivery mode');
  if (!['explicit', 'derived', 'disabled'].includes(instrumentationMode)) {
    fail('маршрут не объявил instrumentation mode');
  }
  const repoList = Array.isArray(repositories) ? repositories : [];
  const repositoryNames = new Set<string | undefined>(repoList.map((repo) => repo?.name));
  if (repositoryNames.has(undefined) || repositoryNames.size !== repoList.length || !repoList.length) {
    fail('profile repository topology недоступна');
  }
  const knownNames = repositoryNames as Set<string>;

  const requestedTargets = parseDeliveryTargets(deliveryTargets, knownNames);
  const configuredTargets = new Map(repoList
    .filter((repo) => repo.targetBranch)
    .map((repo) => [repo.name, repo.targetBranch]));
  if (deliveryMode === 'publish') {
    const missing = repoList.map((repo) => repo.name).filter((name) => !configuredTargets.has(name));
    if (missing.length) {
      fail(`profile_delivery_targets: не заданы ветки для ${missing.join(', ')}`);
    }
    // Старые клиенты могли присылать targets явно. Принимаем только exact-повтор
    // trusted profile contract; пустой список означает «взять из профиля».
    if (requestedTargets.size && (
      requestedTargets.size !== configuredTargets.size
      || repoList.some((repo) => requestedTargets.get(repo.name) !== configuredTargets.get(repo.name))
    )) {
      fail('delivery targets должны точно совпадать с конфигурацией профиля');
    }
  } else if (requestedTargets.size) {
    fail('маршрут без ship не принимает delivery targets');
  }

  if (!Array.isArray(instrumentationFiles) || instrumentationFiles.length > 64) {
    fail('instrumentationFiles должен быть массивом не более чем из 64 путей');
  }
  const instrumentation = instrumentationFiles.map(
    (value) => parseInstrumentationFile(value, knownNames),
  );
  if (new Set(instrumentation).size !== instrumentation.length) {
    fail('instrumentation file: повтор пути');
  }
  if (instrumentationMode === 'explicit' && !instrumentation.length) {
    fail('маршрут требует хотя бы один instrumentation file');
  }
  if (instrumentationMode !== 'explicit' && instrumentation.length) {
    fail('маршрут не принимает явные instrumentation files');
  }

  const kind = String(diagnosisKind || '');
  const signal = String(diagnosisSignal || '').trim();
  if (kind && !DIAGNOSIS_KINDS.has(kind)) {
    fail('diagnosis kind: functional, performance, data или integration');
  }
  if (signal.length > 200 || /[\n\t\0]/.test(signal)) {
    fail('diagnosis signal: до 200 символов одной строкой');
  }

  return {
    deliveryTargets: deliveryMode === 'publish'
      ? repoList.map((repo) => `${repo.name}=${configuredTargets.get(repo.name)}`)
      : [],
    // Дополнительные действия доставки — решение профиля (`profile_delivery_actions`),
    // а не GrigDesk: движок выдаёт `task-comment` только по явному флагу.
    taskComment: deliveryMode === 'publish' && profileDeliveryActions.includes('task-comment'),
    instrumentationFiles: [...instrumentation].sort(),
    diagnosisKind: kind,
    diagnosisSignal: signal,
  };
}
