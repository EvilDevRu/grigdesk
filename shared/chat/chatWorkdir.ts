
export type ChatWorkdir =
  | { kind: 'grigdesk'; }
  | {
    kind: 'project';
    projectId: string;
    repoKey: string | null;
    worktreePath?: string;
  }
  | { kind: 'path'; path: string; };

export interface ProjectWorktree {
  repoKey: string;
  path: string;
  branch: string;
}

export interface WorkdirCapability {
  switch: 'resume' | 'reseed';
  roots: 'multi' | 'single';
}

/**
 * Общая проверка формы не обращается к файловой системе.
 * Только отсутствие поля означает старый чат; явный мусор не превращается в grigdesk.
 */
export function normalizeChatWorkdir(value: unknown): ChatWorkdir | null {
  if (value === undefined) {
    return { kind: 'grigdesk' };
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }

  const source = value as Record<string, unknown>;
  const keys = Object.keys(source);

  if (source.kind === 'grigdesk' && keys.length === 1) {
    return { kind: 'grigdesk' };
  }
  if (source.kind === 'path' && keys.every((key) => ['kind', 'path'].includes(key))) {
    const input = typeof source.path === 'string' ? source.path.trim() : '';

    return input.startsWith('/') && input.length <= 4096 && !/[\x00-\x1f]/u.test(input)
      ? { kind: 'path', path: input }
      : null;
  }
  if (source.kind === 'project'
    && keys.every((key) => ['kind', 'projectId', 'repoKey', 'worktreePath'].includes(key))) {
    const projectId = typeof source.projectId === 'string' ? source.projectId : '';
    const repoKey = source.repoKey;
    const hasWorktree = Object.hasOwn(source, 'worktreePath');
    const worktreePath = hasWorktree ? source.worktreePath : undefined;

    if (hasWorktree && (repoKey === null || typeof worktreePath !== 'string'
      || !worktreePath.startsWith('/') || worktreePath.length > 4096 || /[\x00-\x1f]/u.test(worktreePath))) {
      return null;
    }

    if (/^[a-z0-9][a-z0-9_-]{0,40}$/u.test(projectId)
      && (repoKey === null || (typeof repoKey === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/u.test(repoKey)))) {
      return {
        kind: 'project',
        projectId,
        repoKey,
        ...(typeof worktreePath === 'string' ? { worktreePath } : {}),
      };
    }
  }

  return null;
}

/**
 * Сравниваем нормализованный выбор без зависимости от порядка полей входного JSON.
 * Отсутствующее поле старого чата эквивалентно явному выбору GrigDesk.
 */
export function sameChatWorkdir(left: unknown, right: unknown): boolean {
  return JSON.stringify(normalizeChatWorkdir(left)) === JSON.stringify(normalizeChatWorkdir(right));
}

/**
 * Короткая подпись выбора пригодна окну и истории.
 * Фактический путь проекта показывает только ответ серверного предпросмотра.
 * Встроенный выбор без проекта — домашняя папка: web передаёт локализованную
 * подпись, серверные плашки и мобильный фасад используют русское умолчание.
 */
export function chatWorkdirLabel(value: unknown, homeLabel = 'Домашняя папка'): string {
  const workdir = normalizeChatWorkdir(value);

  if (workdir?.kind === 'path') {
    return workdir.path;
  }
  if (workdir?.kind === 'project') {
    if (workdir.worktreePath) {
      return workdir.worktreePath;
    }

    return workdir.repoKey ? `${workdir.projectId} · ${workdir.repoKey}` : workdir.projectId;
  }

  return workdir ? homeLabel : 'Папка не определена';
}

/**
 * Недавние папки ограничены восемью нормализованными выборами.
 * Повреждённые записи метаданных не попадают в предлагаемый человеку список.
 */
export function normalizeRecentWorkdirs(value: unknown): ChatWorkdir[] {
  const result: ChatWorkdir[] = [];

  for (const item of Array.isArray(value) ? value : []) {
    const workdir = normalizeChatWorkdir(item);

    if (workdir && !result.some((saved) => sameChatWorkdir(saved, workdir))) {
      result.push(workdir);
    }
    if (result.length === 8) {
      break;
    }
  }

  return result;
}
