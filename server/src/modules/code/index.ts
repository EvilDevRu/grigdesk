// Модуль code — плагин «Код»: просмотр кода и управление Git рабочих копий.
// Дерево файлов и содержимое отдаются по любому ДЕРЕВУ репозитория: основному или
// worktree (их создаёт фабрика под задачи и слоты) — выбор дерева на клиенте.
// Несохранённые изменения считает тот же lib/git.ts, что и диф приёмки задач,
// рисует их тот же Monaco на клиенте.
//
// Доступ: корень обязан быть деревом из `git worktree list` репозитория проекта,
// путь внутри — префикс-проверкой. Это дисциплина, а не песочница: GrigDesk и так
// отдаёт полный шелл в «Терминале», но файловому API за auth-гардом она положена.
import {
  checkEditorIndex, editorIndexVersion, editorTarget, readEditorFile, saveEditorFile,
} from '../../lib/codeEditor.ts';
import { readConflict } from '../../lib/codeGitReview.ts';
import { readPartialDiff, applyPartialIndex } from '../../lib/codePartialIndex.ts';
import { previewGitAction, executeGitAction } from '../../lib/codeGitSelection.ts';
import { GitRecovery } from '../../lib/codeGitRecovery.ts';
import { previewIgnore, appendIgnoreRules } from '../../lib/codeGitIgnore.ts';
import type {
  CodeActionOptions, CodeIgnoreOptions, CodePartialOptions, CodeComparison,
} from '../../../../shared/plugins/code/codeContracts.ts';

import fp from 'fastify-plugin';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { Dirent } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { promises as fs, realpathSync } from 'node:fs';
import path from 'node:path';
import { isRecord } from '../../../../shared/lib/objects.ts';

import { PROFILE_RE, listProjects, projectScopeOptions, type ProjectScopeRoute } from '../../lib/profiles.ts';
import { listProjectRecords, projectRepos } from '../../lib/projects.ts';
import { addWorktree, removeWorktree, worktreeList, worktreePaths } from '../../lib/codeWorktrees.ts';
import type { WorktreeScope } from '../../lib/codeWorktrees.ts';
import { generateChangeSummary, generateCommitTitle } from '../../lib/codeCommitMessage.ts';
import { CodeBranchRuns } from '../../lib/codeBranchRuns.ts';
import type { CommitTargetResolver } from '../../lib/codeCommitMessage.ts';
import type {
  CodeBlameResponse,
  CodeDirectoryResponse,
  CodeCommitsDiffResponse,
  CodeFileDiffResponse,
  CodeFileLogResponse,
  CodeFileResponse,
  CodeGitLogEntry,
  CodePatchResponse,
  CodeGitResponse,
  CodeRepo,
  CodeReposResponse,
  CodeRoot,
  CodeRootsResponse,
  CodeSearchResponse,
  CodeDiffSummaryResponse,
  CodeCommitSearchResponse,
  CodeQuickOpenResponse,
  CodeWorktree,
} from '../../../../shared/plugins/code/codeContracts.ts';
import {
  branchDiff,
  blameFile,
  cleanUntracked,
  CodeGitError,
  commitRangeDiff,
  commitStagedChanges,
  discardWorktreeChanges,
  fileDiffSides,
  fileLog,
  fetchRemote,
  gitTrackingStatus,
  listGitWorktrees,
  patchText,
  pullCurrentBranch,
  pushCurrentBranch,
  searchTree,
  searchCommitLog,
  quickOpenFiles,
  stageWorktreeChanges,
  unstageWorktreeChanges,
  undoLastCommit,
  worktreeChanges,
} from '../../lib/git.ts';

export interface CodeModuleConfig extends Record<string, unknown> {
  profilesDir: string;
  stateDir?: string;
  dataStateDir?: string;
  rootDir?: string;
  mobileDir?: string;
  envPath?: string;
  chatsDir?: string | null;
  telegramDir?: string | null;
  githubDir?: string | null;
  studio3dDir?: string | null;
}

export interface CodePreferences {
  read(): unknown;
}

export interface CodeModuleOptions {
  config: CodeModuleConfig;
  prefs: CodePreferences;
  resolveCommitTarget?: CommitTargetResolver;
  patchMaxBytes?: number;
  searchMaxBytes?: number;
}

interface CodeRoute {
  Params: {
    project: string;
  };
  Querystring: {
    repo?: unknown;
    root?: unknown;
    dir?: unknown;
    directory?: unknown;
    paths?: unknown;
    refs?: unknown;
    path?: unknown;
    edit?: unknown;
    version?: unknown;
    work?: unknown;
    group?: unknown;
    from?: unknown;
    to?: unknown;
    base?: unknown;
    q?: unknown;
    accuracy?: unknown;
    case?: unknown;
    word?: unknown;
  };
  Body: unknown;
}

type ProjectRepo = Omit<CodeRepo, 'trees'>;

interface RootContext {
  repo: ProjectRepo;
  tree: CodeWorktree;
  mainBranch: string;
}

// Флаг «с текущими изменениями» в query: только буквальные 1/true, всё остальное — нет.
function workFlag(value: unknown): boolean {
  return value === '1' || value === 'true';
}

function requestBody(req: FastifyRequest<CodeRoute>): Record<string, unknown> {
  return isRecord(req.body) ? req.body : {};
}

function errorMessage(error: unknown): string {
  return isRecord(error) && typeof error.message === 'string' ? error.message : String(error);
}

/**
 * Пути проекта приходят из bash-профиля и prefs — оба источника вне типов. На границе
 * плагина результат каталога проверяется заново, чтобы произвольное значение не стало
 * файловым корнем.
 */
async function readProjectRepos(
  config: CodeModuleConfig,
  prefs: CodePreferences,
  id: string,
): Promise<ProjectRepo[]> {
  const result: unknown = await projectRepos({
    config,
    prefs,
    id,
  });

  if (!Array.isArray(result)) {
    throw new TypeError('Некорректный список репозиториев проекта');
  }

  return result.map((repo: unknown) => {
    if (!isRecord(repo) || typeof repo.key !== 'string' || typeof repo.dir !== 'string'
        || (repo.from !== undefined && typeof repo.from !== 'string')) {
      throw new TypeError('Некорректный репозиторий проекта');
    }

    return {
      key: repo.key,
      dir: repo.dir,
      ...(typeof repo.from === 'string' ? { from: repo.from } : {}),
    };
  });
}

const exec = promisify(execFile);
const MAX_BYTES = 1_500_000; // как в lib/git.ts: гигантские блобы в браузер не тащим

// Картинки JSON-роут `file` всегда считает бинарными: их отдаёт отдельный raw-роут
// сырыми байтами. Набор только растровый, SVG исключён намеренно (умеет скрипты) —
// тот же принцип, что у просмотрщика документов. Контракт проверяет tests/server/code-raw.test.js.
export const RAW_IMAGE_TYPES = new Map([
  ['png', 'image/png'],
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['gif', 'image/gif'],
  ['webp', 'image/webp'],
  ['bmp', 'image/bmp'],
  ['ico', 'image/x-icon'],
]);
// У картинок свой потолок: байты идут потоком, а не раздуваются в JSON, но скриншоты
// и фото легко переваливают за текстовые 1,5 МБ.
export const RAW_MAX_BYTES = 10_000_000;

// Сегменты, закрытые в ЛЮБОМ дереве: внутренности гита (в .git/config лежат токены
// remote-ов) и конвенция `.state` — в проекте она гитигнорится целиком (`**/.state/`)
// и означает «секреты и рантайм» (служебные каталоги проектов и прежняя раскладка GrigDesk).
const HIDDEN_SEGMENTS = new Set(['.git', '.state']);

/**
 * Данные САМОГО GrigDesk (чаты, Telegram, GitHub, 3D, служебное состояние, ключи телефона,
 * файл .env): в дифе их нет, а в `ls`/`file` они были бы видны, если попали в дерево проекта.
 *
 * Закрываются по фактическому пути из config, а НЕ по имени: имена настраиваются
 * переменными окружения, а одноимённый каталог в чужом репозитории — чужой код,
 * прятать его нельзя (сравни с `git`: там путь от клиента не приходит вовсе).
 */
function hiddenDirs(config: CodeModuleConfig): string[] {
  return [config.chatsDir, config.telegramDir, config.githubDir, config.studio3dDir,
    config.dataStateDir, config.mobileDir, config.envPath]
    .filter((dir): dir is string => typeof dir === 'string' && Boolean(dir))
    .map((d) => path.resolve(d));
}

/**
 * Закрывает служебные сегменты на любой глубине дерева. Каталоги данных GrigDesk
 * проверяются по фактическому пути, чтобы не скрывать одноимённые чужие каталоги.
 */
export function isHiddenPath(abs: string, dirs: readonly string[] = []): boolean {
  const p = path.resolve(abs);

  if (p.split(path.sep).some((seg) => HIDDEN_SEGMENTS.has(seg))) {
    return true;
  }

  return dirs.some((dir) => p === dir || p.startsWith(dir + path.sep));
}

/**
 * Скрытость проверяется и по настоящему пути: после переноса данных в коде остаются ссылки
 * (`.env` → файл настроек в папке данных), а чтение файла идёт по ссылке к ключам.
 */
export function isHiddenReal(abs: string, dirs: readonly string[] = []): boolean {
  if (isHiddenPath(abs, dirs)) {
    return true;
  }

  try {
    return isHiddenPath(realpathSync(abs), dirs);
  } catch {
    return false;
  }
}

/**
 * Возвращает основное дерево первым, сохраняя порядок Git worktree list.
 * Бейдж задачи выводится из имени каталога или ветки и не влияет на доступ.
 */
async function worktrees(dir: string): Promise<CodeWorktree[]> {
  const trees = await listGitWorktrees(dir);

  return trees.map(({ path: root, branch, main }) => {
    // Бейдж задачи — косметика по конвенциям фабрики: каталог …tNNNN или ветка task-NNNN.
    const name = path.basename(root);
    const byDir = name.match(/t\d{3,6}$/u);
    const byBranch = branch.match(/^task-(\d{3,6})/u);

    return {
      path: root,
      branch,
      main,
      name: main ? 'основной' : name,
      task: byDir?.[0] ?? (byBranch ? `t${byBranch[1]}` : ''),
    };
  });
}

/**
 * Регистрирует просмотр файлов и явные Git-действия для деревьев проекта.
 * Файловая граница проверяется до чтения, а мутации одного дерева сериализуются.
 */
const codeModule: FastifyPluginAsync<CodeModuleOptions> = async (fastify, opts) => {
  const {
    config,
    prefs,
    resolveCommitTarget,
  } = opts;
  const hidden = hiddenDirs(config);
  const mutatingRoots = new Set<string>();
  const recovery = new GitRecovery();
  const removing = new Set<string>();
  const branchRuns = config.dataStateDir ? new CodeBranchRuns(config.dataStateDir, config.rootDir) : null;

  fastify.addHook('onClose', async () => recovery.clear());

  fastify.decorate('codeBranchBusy', async (root: string) => {
    let canonical = await fs.realpath(root).catch(() => root);

    if ([...removing].some((folder) => canonical === folder || canonical.startsWith(folder + path.sep)
      || folder.startsWith(canonical + path.sep))) {
      return true;
    }

    while (branchRuns) {
      if (await branchRuns.busy(canonical)) {
        return true;
      }

      const parent = path.dirname(canonical);

      if (parent === canonical) {
        break;
      }

      canonical = parent;
    }

    return false;
  });

  // Живой гейт (как у video): тумблер в настройках действует без рестарта.
  const gate = (reply: FastifyReply) => fastify.pluginEnabled('code') ? null : reply.code(403).send({
    error: 'plugin_disabled',
    message: 'Плагин «Код» выключен — «Настройки → Плагины»',
  });

  /**
   * Разрешает репозиторий по метке проекта и проверяет принадлежность root.
   * Неизвестное дерево получает отказ до любых файловых или Git-операций.
   */
  async function resolveRoot(
    req: FastifyRequest<CodeRoute>,
    reply: FastifyReply,
  ): Promise<RootContext | null> {
    const id = String(req.params.project);

    if (!PROFILE_RE.test(id)) {
      reply.code(400).send({ error: 'bad_project' });

      return null;
    }

    const repos = await readProjectRepos(config, prefs, id);
    const repo = repos.find((r) => r.key === String(req.query.repo || ''));

    if (!repo) {
      reply.code(404).send({
        error: 'no_repo',
        message: 'у проекта нет такого репозитория',
      });

      return null;
    }

    let trees: CodeWorktree[] = [];

    try {
      trees = await worktrees(repo.dir);
    } catch {
      // Не Git или недоступен: ниже возвращается тот же no_git.
    }

    if (!trees.length) {
      reply.code(404).send({
        error: 'no_git',
        message: `${repo.dir}: не git-репозиторий или недоступен`,
      });

      return null;
    }

    const want = String(req.query.root || '') || trees[0]?.path;
    const tree = trees.find((t) => t.path === want);

    if (!tree) {
      reply.code(400).send({
        error: 'bad_root',
        message: 'root не является деревом этого репозитория',
      });

      return null;
    }

    return {
      repo,
      tree,
      mainBranch: trees[0]?.branch || '',
    };
  }

  /**
   * Абсолютный путь внутри дерева: нормализация + запрет выхода за корень.
   */
  function inside(root: string, rel: unknown, reply: FastifyReply): string | null {
    const abs = path.resolve(root, String(rel || ''));

    if (abs !== root && !abs.startsWith(root + path.sep)) {
      reply.code(400).send({ error: 'bad_path' });

      return null;
    }

    return abs;
  }

  /**
   * Возвращает безопасный текст Git-ошибки без credential userinfo из remote URL.
   * Полная команда из `Error.message` используется лишь когда stderr отсутствует.
   */
  function gitErrorMessage(error: unknown): string {
    const detail = isRecord(error) ? error : {};
    const source = String(detail.stderr || detail.stdout || detail.message || 'Git отклонил действие.');
    const redacted = source.replace(
      /([a-z][a-z0-9+.-]*:\/\/)([^/@\s]+)@/giu,
      '$1',
    );

    return redacted.trim().slice(-2_000) || 'Git отклонил действие.';
  }

  /**
   * Сохраняет код ожидаемого отказа Git и скрывает credentials в неизвестной ошибке.
   * Сбой процесса логируется, но не меняет протокол HTTP-ошибки действия.
   */
  function sendGitError(reply: FastifyReply, error: unknown): FastifyReply {
    const known = error instanceof CodeGitError;
    const status = known ? error.status : 409;
    const code = known ? error.code : 'git_failed';
    const message = known ? error.message : gitErrorMessage(error);

    if (!known) {
      fastify.log.warn({ err: error }, 'плагин «Код»: Git-действие не выполнено');
    }

    return reply.code(status).send({
      error: code,
      message,
    });
  }

  /**
   * Сериализует мутации одного worktree. Два окна могут нажать commit/stage одновременно,
   * но индекс должен меняться в определённом порядке, а не через случайный index.lock.
   */
  async function mutateRoot<Result>(
    ctx: RootContext,
    reply: FastifyReply,
    action: (root: string) => Promise<Result>,
  ): Promise<Result | FastifyReply> {
    const root = ctx.tree.path;

    if (mutatingRoots.has(root) || await fastify.codeBranchBusy?.(root)) {
      return reply.code(409).send({
        error: 'git_busy',
        message: 'В этой рабочей копии уже выполняется другое Git-действие.',
      });
    }

    if (mutatingRoots.has(root)) {
      return reply.code(409).send({ error: 'git_busy' });
    }

    mutatingRoots.add(root);

    try {
      return await action(root);
    } catch (error) {
      return sendGitError(reply, error);
    } finally {
      mutatingRoots.delete(root);
    }
  }

  // Карта «абсолютный корень дерева → проект/репозиторий» с явной областью каталога.
  // Нужна мосту из чата: клиент по ней превращает файловую ссылку из ответа агента
  // в открытие этого файла панелью «Код». Ссылка — навигация, а не доступ: чтение
  // всё равно идёт обычными ls/file/raw с их проверками.
  fastify.get<ProjectScopeRoute>('/api/code/roots', projectScopeOptions, async (req, reply) => {
    if (gate(reply)) {
      return reply;
    }

    const ids = await listProjects(config, prefs, req.query.scope);
    const roots: CodeRoot[] = [];

    await Promise.all(ids.map(async (id) => {
      const repos = await readProjectRepos(config, prefs, id);

      await Promise.all(repos.map(async (repo) => {
        const trees = await worktrees(repo.dir).catch(() => []);

        for (const tree of trees) {
          roots.push({
            project: id,
            repo: repo.key,
            root: tree.path,
            main: tree.main,
            branch: tree.branch,
          });
        }
      }));
    }));

    return { roots } satisfies CodeRootsResponse;
  });

  // Репозитории проекта с их деревьями — для селекторов плагина.
  fastify.get<CodeRoute>('/api/code/:project/repos', async (req, reply) => {
    if (gate(reply)) {
      return reply;
    }

    const id = String(req.params.project);

    if (!PROFILE_RE.test(id)) {
      return reply.code(400).send({ error: 'bad_project' });
    }

    const repos = await readProjectRepos(config, prefs, id);

    return {
      repos: await Promise.all(repos.map(async (r) => {
        // Паспорт может указывать на дополнительное дерево через символическую ссылку.
        // Клиенту нужен физический корень для выбора папки, а путь в паспорте сохраняем.
        const [dir, trees] = await Promise.all([
          fs.realpath(r.dir).catch(() => r.dir),
          worktrees(r.dir).catch(() => []),
        ]);

        return {
          key: r.key,
          dir: r.dir,
          from: r.from,
          trees: trees.map((tree) => ({ ...tree, registered: tree.path === dir })),
        };
      })),
    } satisfies CodeReposResponse;
  });

  /**
   * Оператор работает с регистрацией проекта, а не с произвольным Git-каталогом.
   * Отдельный список для Qt не добавляет команды, журналы и пути чатов в GET repos.
   */
  function treeScope(repo: ProjectRepo): WorktreeScope {
    const snapshot = prefs.read();
    const active = [config.rootDir, config.stateDir].filter((dir): dir is string => !!dir);
    const registered = listProjectRecords({ read: () => snapshot }).flatMap((record) =>
      [...record.repos, ...record.additionalRepos].map((item) => path.resolve(item.dir)));

    return {
      dir: repo.dir,
      stateDir: config.stateDir,
      protectedPaths: [...hidden, ...registered, ...active],
      hidden: (folder) => isHiddenReal(folder, hidden),
      usage: fastify.codeWorktreeUsage,
    };
  }

  /**
   * Управление деревьями разрешено только пользователю. Для чтения можно взять
   * основную папку из Git, но запись всегда адресована явно указанному корню.
   */
  async function treeRoot(req: FastifyRequest<CodeRoute>, reply: FastifyReply) {
    if (gate(reply)) {
      return null;
    }
    if (req.authKind !== 'session') {
      reply.code(403).send({ error: 'session_required' });

      return null;
    }
    if (req.method === 'POST' && (typeof req.query.root !== 'string' || !req.query.root
      || requestBody(req).confirmed !== true)) {
      reply.code(400).send({ error: 'worktree_invalid' });

      return null;
    }

    return resolveRoot(req, reply);
  }

  fastify.get<CodeRoute>('/api/code/:project/worktrees', async (req, reply) => {
    const ctx = await treeRoot(req, reply);

    if (!ctx) {
      return reply;
    }

    try {
      const paths = worktreePaths(req.query.paths);

      return await worktreeList(treeScope(ctx.repo), paths, req.query.refs === '1');
    } catch (error) {
      return sendGitError(reply, error);
    }
  });

  fastify.post<CodeRoute>('/api/code/:project/worktree-add', async (req, reply) => {
    const ctx = await treeRoot(req, reply);

    if (!ctx) {
      return reply;
    }

    return mutateRoot(ctx, reply, (root) => addWorktree(treeScope(ctx.repo), root, requestBody(req)));
  });

  fastify.post<CodeRoute>('/api/code/:project/worktree-remove', async (req, reply) => {
    const ctx = await treeRoot(req, reply);

    if (!ctx) {
      return reply;
    }

    return mutateRoot(ctx, reply, async (root) => {
      removing.add(root);

      try {
        return await removeWorktree(treeScope(ctx.repo), root, requestBody(req).expectedVersion);
      } finally {
        removing.delete(root);
      }
    });
  });

  /**
   * Runtime меняет только основную папку и только по сессии человека.
   * Существующие worktree остаются доступными для просмотра и своих Git-действий.
   */
  async function branchRoot(req: FastifyRequest<CodeRoute>, reply: FastifyReply) {
    if (gate(reply)) {
      return null;
    }
    if (req.authKind !== 'session') {
      reply.code(403).send({ error: 'session_required' });

      return null;
    }
    if (!branchRuns) {
      reply.code(409).send({ error: 'branch_runtime_unavailable' });

      return null;
    }

    const ctx = await resolveRoot(req, reply);

    if (!ctx) {
      return null;
    }
    if (!ctx.tree.main) {
      reply.code(409).send({
        error: 'main_checkout_required',
        message: 'Для переключения стенда выберите основную рабочую папку репозитория.',
      });

      return null;
    }

    const root = await fs.realpath(ctx.tree.path);
    const state = await fs.realpath(config.dataStateDir!);

    if (state === root || state.startsWith(`${root}${path.sep}`)) {
      reply.code(409).send({
        error: 'branch_state_in_checkout',
        message: 'Для переключения веток папка данных GrigDesk должна находиться вне репозитория.',
      });

      return null;
    }

    return { ctx, root };
  }

  fastify.get<CodeRoute>('/api/code/:project/branches', async (req, reply) => {
    const target = await branchRoot(req, reply);

    if (!target) {
      return reply;
    }

    try {
      return await branchRuns!.overview(target.root);
    } catch (error) {
      return sendGitError(reply, error);
    }
  });

  fastify.post<CodeRoute>('/api/code/:project/branch-settings', async (req, reply) => {
    const target = await branchRoot(req, reply);

    if (!target) {
      return reply;
    }

    try {
      await branchRuns!.configure(target.root, req.body);

      return await branchRuns!.overview(target.root);
    } catch (error) {
      return sendGitError(reply, error);
    }
  });

  fastify.post<CodeRoute>('/api/code/:project/switch-branch', async (req, reply) => {
    const target = await branchRoot(req, reply);

    if (!target) {
      return reply;
    }

    const body = requestBody(req);

    if (typeof body.ref !== 'string' || body.confirmed !== true
      || typeof body.expectedCommit !== 'string' || typeof body.expectedHead !== 'string') {
      return reply.code(400).send({ error: 'branch_confirmation_required' });
    }

    return mutateRoot(target.ctx, reply, async () => {
      await branchRuns!.start(target.root, body.ref as string, {
        commit: body.expectedCommit as string,
        head: body.expectedHead as string,
      }, () => (
        fastify.codeAgentsBusy?.(target.root) ?? Promise.resolve(false)
      ));

      return branchRuns!.overview(target.root);
    });
  });

  // Содержимое каталога — дерево ленивое, каталог читается при раскрытии.
  fastify.get<CodeRoute>('/api/code/:project/ls', async (req, reply) => {
    if (gate(reply)) {
      return reply;
    }

    const ctx = await resolveRoot(req, reply);

    if (!ctx) {
      return reply;
    }

    const abs = inside(ctx.tree.path, req.query.dir, reply);

    if (!abs) {
      return reply;
    }

    if (isHiddenReal(abs, hidden)) {
      return reply.code(404).send({
        error: 'no_dir',
        message: 'служебный каталог закрыт для просмотра',
      });
    }

    let entries: Dirent[] = [];

    try {
      entries = await fs.readdir(abs, { withFileTypes: true });
    } catch (error) {
      return reply.code(404).send({
        error: 'no_dir',
        message: errorMessage(error),
      });
    }

    return {
      entries: entries
        .filter((e) => !isHiddenReal(path.join(abs, e.name), hidden))
        .map((e) => ({
          name: e.name,
          dir: e.isDirectory(),
        }))
        .sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : (a.dir ? -1 : 1))),
    } satisfies CodeDirectoryResponse;
  });

  // Обычный просмотр сохраняет прежний контракт. Редактор запрашивает версию явно.
  fastify.get<CodeRoute>('/api/code/:project/file', async (req, reply) => {
    if (gate(reply)) {
      return reply;
    }

    const ctx = await resolveRoot(req, reply);

    if (!ctx) {
      return reply;
    }

    if (req.query.edit === '1' && process.platform === 'linux') {
      try {
        const file = await reviewPath(ctx.tree.path, req.query.path);

        return await editorTarget(ctx.tree.path, ctx.tree.branch, file, MAX_BYTES, (target) =>
          readEditorFile(target, req.query.version));
      } catch (error) {
        return sendGitError(reply, error);
      }
    }

    const abs = inside(ctx.tree.path, req.query.path, reply);

    if (!abs) {
      return reply;
    }

    if (isHiddenReal(abs, hidden)) {
      return reply.code(404).send({
        error: 'no_file',
        message: 'служебный каталог закрыт для просмотра',
      });
    }

    let buf: Buffer;

    try {
      buf = await fs.readFile(abs);
    } catch (error) {
      return reply.code(404).send({
        error: 'no_file',
        message: errorMessage(error),
      });
    }

    const binary = buf.subarray(0, 8000).includes(0);
    const tooBig = buf.length > MAX_BYTES;

    return {
      size: buf.length,
      binary,
      tooBig,
      content: binary || tooBig ? '' : buf.toString('utf8'),
    } satisfies CodeFileResponse;
  });

  // Изменять текст может только человек в явно указанной рабочей копии.
  // Экранированный JSON бывает больше исходного документа в шесть раз.
  const editOptions = { bodyLimit: MAX_BYTES * 6 + 4096 };

  fastify.put<CodeRoute>('/api/code/:project/file', editOptions, async (req, reply) => {
    if (gate(reply)) {
      return reply;
    }
    if (req.authKind !== 'session') {
      return reply.code(403).send({ error: 'session_required' });
    }
    if (typeof req.query.root !== 'string' || !req.query.root) {
      return reply.code(400).send({ error: 'bad_root' });
    }

    const ctx = await resolveRoot(req, reply);

    if (!ctx) {
      return reply;
    }

    return mutateRoot(ctx, reply, async (root) => {
      const file = await reviewPath(root, req.query.path);

      return editorTarget(root, ctx.tree.branch, file, MAX_BYTES, (target) =>
        saveEditorFile(target, requestBody(req)));
    });
  });

  // Сырые байты растровой картинки — предпросмотр в панели вместо пустого Monaco.
  fastify.get<CodeRoute>('/api/code/:project/raw', async (req, reply) => {
    if (gate(reply)) {
      return reply;
    }

    const ctx = await resolveRoot(req, reply);

    if (!ctx) {
      return reply;
    }

    const abs = inside(ctx.tree.path, req.query.path, reply);

    if (!abs) {
      return reply;
    }

    if (isHiddenReal(abs, hidden)) {
      return reply.code(404).send({
        error: 'no_file',
        message: 'служебный каталог закрыт для просмотра',
      });
    }

    const type = RAW_IMAGE_TYPES.get(path.extname(abs).slice(1).toLowerCase());

    if (!type) {
      return reply.code(415).send({
        error: 'not_image',
        message: 'raw отдаёт только растровые изображения',
      });
    }

    let buf: Buffer;

    try {
      buf = await fs.readFile(abs);
    } catch (error) {
      return reply.code(404).send({
        error: 'no_file',
        message: errorMessage(error),
      });
    }

    if (buf.length > RAW_MAX_BYTES) {
      return reply.code(413).send({
        error: 'too_big',
        message: `файл ${buf.length} байт — больше потолка ${RAW_MAX_BYTES}`,
      });
    }

    return reply
      .header('Content-Type', type)
      .header('Cache-Control', 'private, no-store')
      .header('X-Content-Type-Options', 'nosniff')
      .send(buf);
  });

  // Гит выбранного дерева: ветка + изменения ДВУМЯ группами (индекс против HEAD и
  // рабочее дерево против индекса, как Source Control в VS Code) + свежие коммиты.
  // Приёмка задач считает своё «поверх HEAD» отдельной функцией: там индекс не при чём.
  fastify.get<CodeRoute>('/api/code/:project/git', async (req, reply) => {
    if (gate(reply)) {
      return reply;
    }

    const ctx = await resolveRoot(req, reply);

    if (!ctx) {
      return reply;
    }

    if (req.query.edit !== '1') {
      return gitSnapshot(ctx);
    }

    try {
      const indexVersion = await editorIndexVersion(ctx.tree);
      const snapshot = await gitSnapshot(ctx);

      await checkEditorIndex(ctx.tree, indexVersion);

      return {
        ...snapshot,
        indexVersion,
        recovery: req.authKind === 'session' ? await recovery.info(ctx.tree.path) : undefined,
      };
    } catch (error) {
      return sendGitError(reply, error);
    }
  });

  /**
   * Получаем одинаковый список для веб-панели и редактора Qt. В режиме редактора
   * вызывающий код дополнительно проверяет, что индекс не менялся во время чтения.
   */
  async function gitSnapshot(ctx: RootContext): Promise<CodeGitResponse> {
    const [diff, tracking] = await Promise.all([
      worktreeChanges(ctx.tree.path, { withContent: false }),
      gitTrackingStatus(ctx.tree.path),
    ]);
    let log: CodeGitLogEntry[] = [];

    try {
      const { stdout } = await exec(
        'git',
        ['-C', ctx.tree.path, 'log', '-50', '--pretty=%h\t%s\t%cr'],
        {
          maxBuffer: 1024 * 1024,
          env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
        },
      );

      log = stdout.split('\n').filter(Boolean).map((l) => {
        const [hash = '', subject = '', when = ''] = l.split('\t');

        return {
          hash,
          subject,
          when,
        };
      });
    } catch {
      // Репозиторий без коммитов отдаёт пустую историю.
    }

    const headMessage = (await exec(
      'git',
      ['-C', ctx.tree.path, 'log', '-1', '--pretty=%B'],
      {
        maxBuffer: 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      },
    ).then(({ stdout }) => stdout.trim()).catch(() => ''));

    return {
      ...diff,
      tracking,
      log,
      headMessage,
    } satisfies CodeGitResponse;
  }

  // Стороны выбранного файла читаются отдельно от списка `/git` по метаданным свежей группы.
  fastify.get<CodeRoute>('/api/code/:project/file-diff', async (req, reply) => {
    if (gate(reply)) {
      return reply;
    }

    const ctx = await resolveRoot(req, reply);

    if (!ctx) {
      return reply;
    }

    const group = String(req.query.group || '');

    if (group !== 'staged' && group !== 'work' && group !== 'commits') {
      return reply.code(400).send({
        error: 'bad_group',
        message: 'Неизвестная группа дифа.',
      });
    }

    try {
      return await fileDiffSides(ctx.tree.path, {
        group,
        path: String(req.query.path || ''),
        ...(req.query.base === undefined ? {} : { base: String(req.query.base) }),
        ...(req.query.to === undefined ? {} : { to: String(req.query.to) }),
        work: workFlag(req.query.work),
      }) satisfies CodeFileDiffResponse;
    } catch (routeError) {
      return sendGitError(reply, routeError);
    }
  });

  /**
   * Проверяет буквальный путь и каждого существующего предка до чтения новых API.
   * Ссылка наружу и фактическая служебная папка закрыты той же границей, что обычный file.
   */
  async function reviewPath(root: string, value: unknown): Promise<string> {
    if (typeof value !== 'string' || !value || value.includes('\0') || path.isAbsolute(value)
      || value.split('/').some((part) => !part || part === '.' || part === '..')) {
      throw new CodeGitError('bad_path', 'Нужен буквальный путь внутри репозитория.', 400);
    }

    const absolute = path.resolve(root, value);
    let ancestor = absolute;

    while (ancestor !== root) {
      if (isHiddenReal(ancestor, hidden)) {
        throw new CodeGitError('hidden_path', 'Путь недоступен.', 403);
      }

      try {
        const actual = await fs.realpath(ancestor);

        if (actual !== root && !actual.startsWith(root + path.sep)) {
          throw new CodeGitError('bad_path', 'Реальный путь находится вне репозитория.', 400);
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          throw error;
        }
      }

      ancestor = path.dirname(ancestor);
    }

    return value;
  }

  /**
   * Новые review-маршруты наследуют общий gate, resolveRoot и mutex мутаций.
   * Поля тела проверяются до запуска Git; клиентский patch никогда не принимается.
   */
  for (const action of ['review-fingerprints', 'conflict', 'partial-diff', 'partial-index',
    'action-preview', 'action-execute', 'action-restore', 'patch', 'ignore-preview', 'ignore']) {
    const mutation = ['partial-index', 'action-execute', 'action-restore', 'ignore'].includes(action);
    const method = ['conflict', 'partial-diff'].includes(action) ? 'GET' : 'POST';

    fastify.route<CodeRoute>({
      method,
      url: `/api/code/:project/${action}`,
      handler: async (req, reply) => {
        if (gate(reply)) {
          return reply;
        }

        const editorAction = action === 'action-restore'
          || (action === 'action-execute' && requestBody(req).section !== undefined);
        const ctx = editorAction ? await treeRoot(req, reply) : await resolveRoot(req, reply);

        if (!ctx) {
          return reply;
        }

        /**
         * Исполняет одну проверенную review-команду в разрешённом дереве.
         * Чтения и мутации используют одинаковую политику входных путей.
         */
        const execute = async (root: string) => {
          const body = requestBody(req);
          const hide = (absolute: string) => isHiddenReal(absolute, hidden);

          if (action === 'review-fingerprints') {
            if (!Array.isArray(body.comparisons) || body.comparisons.length > 500) {
              throw new CodeGitError('bad_comparisons', 'Не больше 500 сравнений за запрос.', 400);
            }

            const comparisons = [];

            for (const value of body.comparisons) {
              if (!isRecord(value) || !['work', 'staged', 'commits'].includes(String(value.group))) {
                throw new CodeGitError('bad_comparisons', 'Некорректное сравнение.', 400);
              }

              const file = await reviewPath(root, value.path);
              const comparison: CodeComparison = {
                group: value.group as CodeComparison['group'],
                path: file,
                ...(typeof value.base === 'string' ? { base: value.base } : {}),
                ...(typeof value.to === 'string' ? { to: value.to } : {}),
                ...(typeof value.work === 'boolean' ? { work: value.work } : {}),
              };

              try {
                const diff = await fileDiffSides(root, comparison);

                comparisons.push({ ...comparison, fingerprint: diff.fingerprint });
              } catch (error) {
                if (!(error instanceof CodeGitError) || error.code !== 'no_file') {
                  throw error;
                }

                comparisons.push({ ...comparison, fingerprint: null });
              }
            }

            return { comparisons };
          }

          if (action === 'conflict' || action === 'partial-diff') {
            const file = await reviewPath(root, req.query.path);

            if (action === 'conflict') {
              return readConflict(root, file);
            }

            const { raw: _raw, ...result } = await readPartialDiff(root, String(req.query.group), file);

            return result;
          }

          if (action === 'partial-index') {
            const file = await reviewPath(root, body.path);

            if (!['work', 'staged'].includes(String(body.group)) || typeof body.token !== 'string'
              || !Array.isArray(body.atomIds) || !body.atomIds.every((id) => typeof id === 'string')) {
              throw new CodeGitError('bad_partial', 'Некорректный выбор строк.', 400);
            }

            return applyPartialIndex(root, { ...body, path: file } as unknown as CodePartialOptions);
          }

          if (body.directory !== undefined) {
            await reviewPath(root, body.directory);
          }

          if (body.paths !== undefined) {
            if (!Array.isArray(body.paths) || body.paths.length > 10000
              || !body.paths.every((file) => typeof file === 'string')) {
              throw new CodeGitError('bad_paths', 'Нужен список буквальных путей.', 400);
            }

            for (const file of body.paths) {
              await reviewPath(root, file);
            }
          }

          if (action === 'patch') {
            if ((body.group !== 'work' && body.group !== 'staged')
              || !Array.isArray(body.paths) || !body.paths.length) {
              throw new CodeGitError('bad_scope', 'Укажите группу и непустой список файлов.', 400);
            }

            return patchText(root, {
              group: body.group,
              paths: body.paths,
              isHidden: (file) => hide(path.join(root, file)),
            }, opts.patchMaxBytes);
          }

          if (action === 'action-restore') {
            return recovery.restore(root, body.token, body.paths);
          }

          if (action === 'action-preview' || action === 'action-execute') {
            const options = body as unknown as CodeActionOptions;

            return action === 'action-preview' ? previewGitAction(root, options, hide)
              : executeGitAction(root, options, hide, recovery);
          }

          const options = body as unknown as CodeIgnoreOptions;

          if (action === 'ignore-preview') {
            const preview = await previewIgnore(root, options, hide);
            const { filename: _filename, content: _content, ...result } = preview;

            return result;
          }

          return appendIgnoreRules(root, options, hide);
        };

        if (mutation) {
          return mutateRoot(ctx, reply, execute);
        }

        try {
          return await execute(ctx.tree.path);
        } catch (error) {
          return sendGitError(reply, error);
        }
      },
    });
  }

  // Общий диф непрерывного отрезка выбранных коммитов.
  fastify.get<CodeRoute>('/api/code/:project/commits-diff', async (req, reply) => {
    if (gate(reply)) {
      return reply;
    }

    const ctx = await resolveRoot(req, reply);

    if (!ctx) {
      return reply;
    }

    try {
      return await commitRangeDiff(
        ctx.tree.path,
        String(req.query.from || ''),
        String(req.query.to || ''),
        { work: workFlag(req.query.work) },
      ) satisfies CodeCommitsDiffResponse;
    } catch (routeError) {
      return sendGitError(reply, routeError);
    }
  });

  // Все собственные коммиты ветки: worktree сравнивается с основной веткой,
  // основное дерево — с upstream. Форма ответа совпадает с commits-diff.
  fastify.get<CodeRoute>('/api/code/:project/branch-diff', async (req, reply) => {
    if (gate(reply)) {
      return reply;
    }

    const ctx = await resolveRoot(req, reply);

    if (!ctx) {
      return reply;
    }

    try {
      return await branchDiff(ctx.tree.path, {
        main: ctx.tree.main,
        mainBranch: ctx.mainBranch,
      }, { work: workFlag(req.query.work) }) satisfies CodeCommitsDiffResponse;
    } catch (routeError) {
      return sendGitError(reply, routeError);
    }
  });

  // Ограниченный unified patch для обзора группы и черновика вопроса агенту.
  fastify.get<CodeRoute>('/api/code/:project/patch', async (req, reply) => {
    if (gate(reply)) {
      return reply;
    }

    const ctx = await resolveRoot(req, reply);

    if (!ctx) {
      return reply;
    }

    const group = String(req.query.group || '');

    if (group !== 'staged' && group !== 'work' && group !== 'commits') {
      return reply.code(400).send({
        error: 'bad_group',
        message: 'Неизвестная группа патча.',
      });
    }

    try {
      return await patchText(ctx.tree.path, {
        group,
        ...(req.query.directory === undefined ? {} : { directory: String(req.query.directory) }),
        ...(req.query.paths === undefined ? {} : { paths: JSON.parse(String(req.query.paths)) as string[] }),
        ...(req.query.path === undefined ? {} : { path: String(req.query.path) }),
        ...(req.query.base === undefined ? {} : { base: String(req.query.base) }),
        ...(req.query.to === undefined ? {} : { to: String(req.query.to) }),
        work: workFlag(req.query.work),
      }, opts.patchMaxBytes) satisfies CodePatchResponse;
    } catch (routeError) {
      return sendGitError(reply, routeError);
    }
  });

  // История точного файла продолжает путь через rename, но не обходит файловый guard.
  fastify.get<CodeRoute>('/api/code/:project/file-log', async (req, reply) => {
    if (gate(reply)) {
      return reply;
    }

    const ctx = await resolveRoot(req, reply);

    if (!ctx) {
      return reply;
    }

    const abs = inside(ctx.tree.path, req.query.path, reply);

    if (!abs) {
      return reply;
    }
    if (isHiddenReal(abs, hidden)) {
      return reply.code(404).send({
        error: 'no_file',
        message: 'служебный каталог закрыт для просмотра',
      });
    }

    try {
      const result = await fileLog(ctx.tree.path, String(req.query.path || ''));

      return result satisfies CodeFileLogResponse;
    } catch (routeError) {
      return sendGitError(reply, routeError);
    }
  });

  // Blame считается по рабочей копии и наследует тот же файловый guard, что чтение файла.
  fastify.get<CodeRoute>('/api/code/:project/blame', async (req, reply) => {
    if (gate(reply)) {
      return reply;
    }

    const ctx = await resolveRoot(req, reply);

    if (!ctx) {
      return reply;
    }

    const abs = inside(ctx.tree.path, req.query.path, reply);

    if (!abs) {
      return reply;
    }
    if (isHiddenReal(abs, hidden)) {
      return reply.code(404).send({
        error: 'no_file',
        message: 'служебный каталог закрыт для просмотра',
      });
    }

    try {
      const result = await blameFile(ctx.tree.path, String(req.query.path || ''), {
        refactorAware: String(req.query.accuracy || '') === 'refactor',
        isHidden: (relPath) => isHiddenReal(path.join(ctx.tree.path, relPath), hidden),
      });

      return result satisfies CodeBlameResponse;
    } catch (routeError) {
      return sendGitError(reply, routeError);
    }
  });

  // Поиск ограничен по stdout и после Git-фильтра повторно проходит файловый guard.
  fastify.get<CodeRoute>('/api/code/:project/search', async (req, reply) => {
    if (gate(reply)) {
      return reply;
    }

    const ctx = await resolveRoot(req, reply);

    if (!ctx) {
      return reply;
    }

    try {
      return await searchTree(ctx.tree.path, String(req.query.q || ''), {
        limit: opts.searchMaxBytes,
        ignoreCase: String(req.query.case || '') === '0',
        wholeWord: String(req.query.word || '') === '1',
        isHidden: (relPath) => isHiddenReal(path.join(ctx.tree.path, relPath), hidden),
      }) satisfies CodeSearchResponse;
    } catch (routeError) {
      return sendGitError(reply, routeError);
    }
  });

  fastify.get<CodeRoute>('/api/code/:project/quick-open', async (req, reply) => {
    if (gate(reply)) {
      return reply;
    }

    const ctx = await resolveRoot(req, reply);

    if (!ctx) {
      return reply;
    }

    try {
      return await quickOpenFiles(ctx.tree.path, String(req.query.q || ''), {
        isHidden: (relPath) => isHiddenReal(path.join(ctx.tree.path, relPath), hidden),
      }) satisfies CodeQuickOpenResponse;
    } catch (routeError) {
      return sendGitError(reply, routeError);
    }
  });

  fastify.get<CodeRoute>('/api/code/:project/commit-search', async (req, reply) => {
    if (gate(reply)) {
      return reply;
    }

    const ctx = await resolveRoot(req, reply);

    if (!ctx) {
      return reply;
    }

    try {
      const result = await searchCommitLog(ctx.tree.path, String(req.query.q || ''));

      return result satisfies CodeCommitSearchResponse;
    } catch (routeError) {
      return sendGitError(reply, routeError);
    }
  });

  fastify.post<CodeRoute>('/api/code/:project/diff-summary', async (req, reply) => {
    if (gate(reply)) {
      return reply;
    }

    const ctx = await resolveRoot(req, reply);

    if (!ctx) {
      return reply;
    }

    const group = isRecord(req.body) ? req.body.group : null;

    if (group !== 'staged' && group !== 'work') {
      return reply.code(400).send({
        error: 'bad_group',
        message: 'Сводка доступна для групп «индекс» и «рабочая копия».',
      });
    }

    const settings = fastify.pluginSettings?.('code');
    const setting = isRecord(settings) ? settings.commitMessageModel ?? null : null;
    const preferences = prefs.read();
    let result: Awaited<ReturnType<typeof generateChangeSummary>>;

    try {
      result = await generateChangeSummary({
        cwd: ctx.tree.path,
        group,
        modelRef: setting,
        config,
        providerSettings: isRecord(preferences) ? preferences.providerSettings || {} : {},
        log: fastify.log,
        patchMaxBytes: opts.patchMaxBytes,
        isHidden: (relPath) => isHiddenReal(path.join(ctx.tree.path, relPath), hidden),
        ...(resolveCommitTarget ? { resolveTarget: resolveCommitTarget } : {}),
      });
    } catch (routeError) {
      return sendGitError(reply, routeError);
    }

    if (result.ok) {
      return result satisfies CodeDiffSummaryResponse;
    }

    const messages: Record<string, string> = {
      empty_group: 'В этой группе нет доступных изменений для сводки.',
      no_model: 'Выбери модель: «Настройки → Плагины → Код».',
      invalid_model_ref: 'Настройка модели сообщения коммита повреждена — выбери её заново.',
      unknown_provider: 'Выбранный исполнитель больше не доступен — выбери модель заново.',
      unknown_model: 'Выбранной модели больше нет в реестре — выбери модель заново.',
      registry_failed: 'Не удалось прочитать реестр моделей.',
      executor_unavailable: 'Выбранный исполнитель сейчас недоступен.',
      unsafe_model_provider: 'Выбранная модель не поддерживает безопасное чтение diff. '
        + 'Выбери совместимую модель в «Настройки → Плагины → Код».',
      run_failed: 'Модель не смогла составить сводку.',
      bad_model_reply: 'Модель вернула ответ не в ожидаемом формате. Повтори сводку.',
    };
    const upstreamFailure = ['run_failed', 'bad_model_reply', 'registry_failed']
      .includes(result.error);

    return reply.code(upstreamFailure ? 502 : 409).send({
      error: result.error,
      message: messages[result.error] || 'Не удалось составить сводку изменений.',
    });
  });

  // `+` у файла или группы: рабочее дерево → индекс.
  fastify.post<CodeRoute>('/api/code/:project/stage', async (req, reply) => {
    if (gate(reply)) {
      return reply;
    }

    const ctx = await resolveRoot(req, reply);

    if (!ctx) {
      return reply;
    }

    return mutateRoot(ctx, reply, (root) => stageWorktreeChanges(root, {
      all: requestBody(req).all === true,
      paths: requestBody(req).paths,
    }));
  });

  // `−` у файла или группы: индекс → рабочее дерево, сами файлы не меняются.
  fastify.post<CodeRoute>('/api/code/:project/unstage', async (req, reply) => {
    if (gate(reply)) {
      return reply;
    }

    const ctx = await resolveRoot(req, reply);

    if (!ctx) {
      return reply;
    }

    return mutateRoot(ctx, reply, (root) => unstageWorktreeChanges(root, {
      all: requestBody(req).all === true,
      paths: requestBody(req).paths,
    }));
  });

  // Откат tracked-правок рабочего дерева к индексу; untracked сюда не попадают.
  fastify.post<CodeRoute>('/api/code/:project/discard', async (req, reply) => {
    if (gate(reply)) {
      return reply;
    }

    const ctx = await resolveRoot(req, reply);

    if (!ctx) {
      return reply;
    }

    return mutateRoot(ctx, reply, (root) => discardWorktreeChanges(root, {
      all: requestBody(req).all === true,
      paths: requestBody(req).paths,
    }));
  });

  // Удаление новых файлов отделено от restore и принимает только свежий untracked-срез.
  fastify.post<CodeRoute>('/api/code/:project/clean', async (req, reply) => {
    if (gate(reply)) {
      return reply;
    }

    const ctx = await resolveRoot(req, reply);

    if (!ctx) {
      return reply;
    }

    return mutateRoot(ctx, reply, (root) => cleanUntracked(root, {
      paths: requestBody(req).paths,
    }));
  });

  // Коммит берёт только индекс: неявного `git add` здесь нет.
  fastify.post<CodeRoute>('/api/code/:project/commit', async (req, reply) => {
    if (gate(reply)) {
      return reply;
    }

    const ctx = await resolveRoot(req, reply);

    if (!ctx) {
      return reply;
    }

    const body = requestBody(req);

    return mutateRoot(ctx, reply, async (root) => {
      await checkEditorIndex(ctx.tree, body.expectedIndex);

      return commitStagedChanges(root, body.message, { amend: body.amend === true });
    });
  });

  // Soft reset возвращает последний локальный коммит в индекс, не трогая файлы.
  fastify.post<CodeRoute>('/api/code/:project/undo-commit', async (req, reply) => {
    if (gate(reply)) {
      return reply;
    }

    const ctx = await resolveRoot(req, reply);

    if (!ctx) {
      return reply;
    }

    return mutateRoot(ctx, reply, (root) => undoLastCommit(root));
  });

  // Push текущей ветки; ветка без upstream публикуется и закрепляется за remote.
  fastify.post<CodeRoute>('/api/code/:project/push', async (req, reply) => {
    if (gate(reply)) {
      return reply;
    }

    const ctx = await resolveRoot(req, reply);

    if (!ctx) {
      return reply;
    }

    return mutateRoot(ctx, reply, (root) => pushCurrentBranch(root));
  });

  // Fetch обновляет только remote refs и после этого возвращает свежие ahead/behind.
  fastify.post<CodeRoute>('/api/code/:project/fetch', async (req, reply) => {
    if (gate(reply)) {
      return reply;
    }

    const ctx = await resolveRoot(req, reply);

    if (!ctx) {
      return reply;
    }

    return mutateRoot(ctx, reply, (root) => fetchRemote(root));
  });

  // Получение продвигает чистую ветку только через fast-forward, без merge-коммита и rebase.
  fastify.post<CodeRoute>('/api/code/:project/pull', async (req, reply) => {
    if (gate(reply)) {
      return reply;
    }

    const ctx = await resolveRoot(req, reply);

    if (!ctx) {
      return reply;
    }

    return mutateRoot(ctx, reply, (root) => pullCurrentBranch(root));
  });

  // Модель читает только staged diff через model-only transport без инструментов.
  fastify.post<CodeRoute>('/api/code/:project/commit-message', async (req, reply) => {
    if (gate(reply)) {
      return reply;
    }

    const ctx = await resolveRoot(req, reply);

    if (!ctx) {
      return reply;
    }

    const settings = fastify.pluginSettings?.('code');
    const setting = isRecord(settings) ? settings.commitMessageModel ?? null : null;
    const preferences = prefs.read();
    const { expectedIndex } = requestBody(req);
    let result: Awaited<ReturnType<typeof generateCommitTitle>>;

    try {
      await checkEditorIndex(ctx.tree, expectedIndex);
      result = await generateCommitTitle({
        cwd: ctx.tree.path,
        modelRef: setting,
        config,
        providerSettings: isRecord(preferences) ? preferences.providerSettings || {} : {},
        log: fastify.log,
        ...(resolveCommitTarget ? { resolveTarget: resolveCommitTarget } : {}),
      });

      if (result.ok) {
        await checkEditorIndex(ctx.tree, expectedIndex);

        return result;
      }
    } catch (error) {
      return sendGitError(reply, error);
    }

    const messages: Record<string, string> = {
      no_model: 'Выбери модель: «Настройки → Плагины → Код».',
      invalid_model_ref: 'Настройка модели сообщения коммита повреждена — выбери её заново.',
      unknown_provider: 'Выбранный исполнитель больше не доступен — выбери модель заново.',
      unknown_model: 'Выбранной модели больше нет в реестре — выбери модель заново.',
      registry_failed: 'Не удалось прочитать реестр моделей.',
      executor_unavailable: 'Выбранный исполнитель сейчас недоступен.',
      unsafe_model_provider: 'Выбранная модель не поддерживает безопасное чтение diff. '
        + 'Выбери совместимую модель в «Настройки → Плагины → Код».',
      run_failed: 'Модель не смогла составить сообщение коммита.',
      bad_model_reply: 'Модель вернула ответ не в ожидаемом формате. Повтори генерацию.',
    };
    const upstreamFailure = ['run_failed', 'bad_model_reply', 'registry_failed']
      .includes(result.error);

    return reply.code(upstreamFailure ? 502 : 409).send({
      error: result.error,
      message: messages[result.error] || 'Не удалось составить сообщение коммита.',
    });
  });
};

export default fp(codeModule, { name: 'module-code' });
