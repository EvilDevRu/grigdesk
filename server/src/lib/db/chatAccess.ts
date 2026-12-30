import type { WebChatHead } from '../../../../shared/chat/chatListProjection.ts';
import type { ProjectTarget } from '../chat/storage/catalog.ts';
import type { createDbSessionManager } from './sessionManager.ts';

type Sessions = Pick<ReturnType<typeof createDbSessionManager>,
  'get' | 'setChatAccess' | 'changeChatScope' | 'endTurn'>;

interface ChatDirectory {
  heads(project: string): Promise<ProjectTarget[]>;
  head(key: string): Promise<WebChatHead | null>;
  project(task: string | null, workdir: unknown): Promise<string | null>;
  active(key: string): string;
}

export interface ChatGrant {
  scope: 'schema' | 'read';
  chatKey: string;
  title: string;
  duration: 'turn' | '15m' | 'session';
  runId: string;
  expiresAt: number;
}

export type DbChatPort = Pick<ReturnType<typeof createDbChatAccess>, 'attach' | 'endTurn'>;

function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}

/**
 * Каталог чатов принадлежит модулю разговоров. На выдаче допуска повторно
 * проверяем адресную запись и тот же источник проекта, что и при старте хода.
 */
export function createDbChatAccess(sessions: Sessions) {
  let directory: ChatDirectory | undefined;

  function target(head: ProjectTarget) {
    return {
      chatKey: head.id,
      title: String(head.title || head.id).slice(0, 160),
      runId: directory?.active(head.id) || '',
    };
  }

  /**
   * Карточки не содержат переписки, настроек или путей к рабочим копиям.
   * В начале списка идут работающие чаты, для которых доступен допуск на ход.
   */
  async function targets(id: string) {
    const session = sessions.get(id);

    if (!session || !directory) {
      return fail('session_not_found');
    }

    const heads = await directory.heads(session.projectId);

    return heads.filter((head) => !head.archived && head.catalogProjectId === session.projectId)
      .sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0))
      .map(target)
      .sort((a, b) => Number(!!b.runId) - Number(!!a.runId));
  }

  /**
   * Расширение прав проверяет тот же каталог, что и первичная выдача.
   * Архив или смена проекта не дают получить больший объём доступа.
   */
  async function verifyChat(chatKey: string, projectId: string) {
    if (!directory) {
      return fail('chat_scope_unavailable');
    }

    const head = await directory.head(chatKey);

    if (!head || head.id !== chatKey || head.archived || head.catalogProjectId !== projectId) {
      return fail('chat_scope_unavailable');
    }

    const task = head.taskId == null ? null : String(head.taskId);
    const project = await directory.project(task, {
      kind: 'project',
      projectId: head.catalogProjectId,
      repoKey: null,
    });

    if (project !== projectId) {
      return fail('chat_scope_unavailable');
    }

    return target(head);
  }

  /**
   * Прежний маршрут без scope сохраняет чтение с надзором. Новое окно
   * передаёт ограничение только по маршруту, где scope обязателен.
   */
  async function grant(id: string, input: Record<string, unknown>) {
    const { chatKey, duration, generation, scope = 'read' } = input;
    const session = sessions.get(id);

    if (!session || !directory || session.generation !== generation) {
      return fail('session_lost');
    }

    if (typeof chatKey !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/u.test(chatKey)
      || (duration !== 'turn' && duration !== '15m' && duration !== 'session')
      || (scope !== 'schema' && scope !== 'read')) {
      return fail('invalid_grant');
    }

    const { title } = await verifyChat(chatKey, session.projectId);
    const runId = directory.active(chatKey);

    if (duration === 'turn' && (!runId || input.runId !== runId)) {
      return fail('turn_lost');
    }

    return sessions.setChatAccess(id, generation, {
      scope,
      chatKey,
      title,
      duration,
      runId: duration === 'turn' ? runId : '',
      expiresAt: duration === '15m' ? Date.now() + 15 * 60_000 : 0,
    });
  }

  /**
   * Сужение прав действует сразу и при недоступном списке чатов.
   * Срок и исходный ход при переключении остаются серверными.
   */
  async function changeScope(id: string, input: Record<string, unknown>) {
    const { chatKey, generation, scope } = input;
    const session = sessions.get(id);
    const access = session?.chatAccess;

    if (!access || !session || session.generation !== generation || chatKey !== access.chatKey) {
      return fail('session_lost');
    }
    if (scope !== 'schema' && scope !== 'read') {
      return fail('invalid_grant');
    }
    if (scope === 'read') {
      await verifyChat(chatKey, session.projectId);

      if (access.duration === 'turn' && directory?.active(chatKey) !== access.runId) {
        return fail('turn_lost');
      }
    }

    return sessions.changeChatScope(id, generation, scope);
  }

  return {
    targets,
    grant,
    changeScope,
    endTurn: sessions.endTurn,
    attach(source: ChatDirectory) {
      directory = source;
    },
  };
}
