import { installError } from '../packageInstall/errors.ts';

import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';

import type { ChatGrant } from './chatAccess.ts';
import type { DbProfile } from './store.ts';

type Payload = Record<string, unknown>;

type AnyFunction = (...args: never[]) => unknown;

// Сессия глазами всех, кто вне менеджера: ни драйвера, ни канала, ни пароля.
// `generation` растёт на каждой смене доступа агента и на потере соединения.
export interface PublicDbSession {
  id: string;
  profileId: string;
  projectId: string;
  label: string;
  role: string;
  engine: string;
  prod: boolean;
  via: string;
  sshSessionId?: string;
  chatOnly?: boolean;
  agentAllowed: boolean;
  chatAccess?: ChatGrant;
  generation: number;
  readOnlyActive: boolean;
  openedAt: string;
}

export interface DbFailure {
  ok: false;
  error: string;
}

// Канал туннеля: менеджеру нужно только уметь его закрыть.
interface Channel {
  close?: () => unknown;
  end?: () => unknown;
  destroy?: () => unknown;
}

interface LiveRun {
  agent?: boolean;
  stopping?: boolean;
  finished?: boolean;
  id?: string;
  queryId?: string;
  resolve?: (result: DbFailure) => void;
}

interface Login {
  chatOnly?: boolean;
  profile?: DbProfile;
  password?: unknown;
  sshSessionId?: string;
}

interface LiveSession {
  id: string;
  profile: DbProfile;
  engine: Payload;
  handle: Payload | null;
  channel: Channel | null;
  channels: Channel[];
  sshSessionId: string;
  sshGeneration: unknown;
  agentAllowed: boolean;
  chatAccess?: ChatGrant;
  generation: number;
  readOnlyActive: boolean;
  openedAt: string;
  runs: Set<LiveRun>;
  alive: boolean;
  idleTimer: ReturnType<typeof setTimeout> | null;
  grantTimer?: ReturnType<typeof setTimeout>;
  chatOnly?: boolean;
}

export interface DbSessionManagerOptions {
  engines?: Payload;
  sshSessions?: Payload;
  permissionQueue?: Payload;
  idleMs?: number | (() => number);
}

// Копия допуска отделена от данных живой сессии. Внешний получатель
// не может продлить выданный доступ, изменив сериализуемый снимок.
function publicSession(session: LiveSession): PublicDbSession {
  return {
    id: session.id,
    profileId: session.profile.id,
    projectId: session.profile.projectId,
    label: session.profile.label,
    role: session.profile.role,
    engine: session.profile.engine,
    prod: session.profile.prod === true,
    via: session.profile.via,
    ...(session.sshSessionId ? { sshSessionId: session.sshSessionId } : {}),
    ...(session.chatOnly ? { chatOnly: true } : {}),
    agentAllowed: session.agentAllowed,
    ...(session.chatAccess ? { chatAccess: { ...session.chatAccess } } : {}),
    generation: session.generation,
    readOnlyActive: session.readOnlyActive,
    openedAt: session.openedAt,
  };
}

// Отказ менеджера с машинным кодом: HTTP-слой переводит его в статус ответа.
class DbSessionError extends Error {
  code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'DbSessionError';
    this.code = code;
  }
}

function closeChannel(channel: Channel | null | undefined): void {
  channel?.close?.();
  channel?.end?.();
  channel?.destroy?.();
}

/** Менеджер владеет driver handles, SSH-каналами, допусками и активными запросами. */
export function createDbSessionManager(options: DbSessionManagerOptions = {}) {
  const engines = options.engines;
  const sshSessions = options.sshSessions;
  const permissionQueue = options.permissionQueue;
  const idleMs = options.idleMs;
  const sessions = new Map<string, LiveSession>();
  const events = new EventEmitter();
  const active = new Map<string, number>();
  const admission = new Map<string, string>();

  /**
   * Lease синхронно закрывает допуск до первого await замены файлов.
   * Счётчик включает opening, живые handles и незавершённый close.
   */
  function prepareEngineReplace(id: string) {
    if ((active.get(id) ?? 0) > 0 || admission.get(id) === 'engine_replacing') {
      throw installError('engine_busy');
    }

    const previous = admission.get(id);
    let finished = false;

    admission.set(id, 'engine_replacing');

    return {
      /**
       * Только первый исход меняет допуск; повтор finish безопасен.
       * Возврат файлов восстанавливает прежний барьер, успех требует рестарта.
       */
      async finish(outcome: 'installed' | 'reverted' | 'blocked') {
        if (finished) {
          return;
        }

        finished = true;

        if (outcome === 'reverted') {
          if (previous) {
            admission.set(id, previous);
          } else {
            admission.delete(id);
          }
        } else {
          admission.set(id, outcome === 'installed'
            ? 'engine_restart_required' : 'engine_recovery_required');
        }
      },
    };
  }

  // Снятие висящих подтверждений этой сессии: спрашивать про доступ, которого уже
  // нет, нельзя — человек ответил бы на вопрос о мёртвом соединении.
  function cancelPending(sessionId: string, reason: string): void {
    const cancelWhere = permissionQueue?.cancelWhere as
      ((match: (entry: Payload) => boolean, outcome: Payload) => unknown) | undefined;

    cancelWhere?.call(
      permissionQueue,
      (entry: Payload) => entry.origin === 'db' && entry.sessionId === sessionId,
      { allow: false, error: reason },
    );
  }

  function emit(type: string, session: LiveSession, extra: Payload = {}): void {
    events.emit('change', { type, session: publicSession(session), ...extra });
  }

  function resetIdle(session: LiveSession): void {
    if (session.idleTimer) clearTimeout(session.idleTimer);

    const delay = Math.max(0, Number(typeof idleMs === 'function' ? idleMs() : idleMs) || 0);

    if (!delay) return;
    session.idleTimer = setTimeout(() => void close(session.id, 'idle_timeout'), delay);
    session.idleTimer.unref?.();
  }

  /**
   * Только одно поколение SSH может владеть обоими каналами открытия.
   * Пока драйвер входит, соединение учитывается и в запрете замены пакета.
   */
  async function connect(
    { profile, password, sshSessionId = '', chatOnly = false }: Login,
    test?: 'database' | 'tunnel',
  ): Promise<PublicDbSession | null> {
    const target = profile as DbProfile;
    const lookupEngine = engines?.get as AnyFunction | undefined;
    const engine = lookupEngine?.call(engines, target?.engine as never) as Payload;
    if (!engine) throw new DbSessionError('engine_not_found', 'Движок БД не найден');

    const blocked = admission.get(target.engine);

    if (blocked) {
      if (Buffer.isBuffer(password)) {
        password.fill(0);
      }

      throw new DbSessionError(blocked, 'Драйвер заменяется или требует перезапуска сервера.');
    }

    active.set(target.engine, (active.get(target.engine) ?? 0) + 1);

    const secret = Buffer.isBuffer(password) ? password : Buffer.from(String(password || ''));
    const channels: Channel[] = [];
    let channel: Channel | null = null;
    let handle: Payload | null = null;
    let keep = false;
    let sshGeneration: unknown = null;
    let openStream: (() => Promise<Channel>) | null = null;

    try {
      if (test === 'tunnel' && target.via !== 'ssh') {
        throw new DbSessionError('ssh_session_not_found', 'Профиль не использует туннель.');
      }
      if (test === 'database' && (typeof engine.probe !== 'function'
        || (engine.capabilities as Payload | undefined)?.probe !== true)) {
        throw new DbSessionError('engine_not_found', 'Проверка соединения недоступна.');
      }
      if (target.via === 'ssh') {
        const lookup = sshSessions?.get as AnyFunction | undefined;
        const ssh = lookup?.call(sshSessions, sshSessionId as never) as Payload | null;

        if (!ssh || ssh.projectId !== target.projectId || ssh.alive === false) {
          throw new DbSessionError(
            'ssh_session_not_found',
            'SSH-сессия для профиля БД недоступна',
          );
        }
        if ((engine.capabilities as Payload | undefined)?.ssh === false) {
          throw new DbSessionError('ssh_forward_unavailable', 'Драйвер не поддерживает SSH.');
        }

        sshGeneration = ssh.generation;

        const forward = (sshSessions?.forwardOut || sshSessions?.openForward) as
          ((id: string, request: Payload) => Promise<Channel>) | undefined;

        if (typeof forward !== 'function') {
          throw new DbSessionError(
            'ssh_forward_unavailable',
            'SSH transport не поддерживает direct-tcpip',
          );
        }
        // Отмена запроса и таймаут требуют СВОЕГО канала: рабочий занят самим запросом,
        // а второй сокет мимо туннеля ушёл бы напрямую и обошёл рубеж.
        openStream = async () => {
          const next = await forward.call(sshSessions, sshSessionId, {
            projectId: target.projectId,
            generation: ssh.generation,
            host: target.host,
            port: target.port,
          });

          if (!next) {
            throw new DbSessionError('ssh_forward_unavailable', 'SSH-канал не открыт.');
          }

          channels.push(next);

          return next;
        };
        channel = await openStream();
      }
      if (test !== 'tunnel') {
        handle = await (engine.open as (input: Payload) => Promise<Payload>)({
          profile: structuredClone(target),
          password: secret,
          stream: channel,
          openStream,
        });

        if (test === 'database') {
          const probe = engine.probe as (handle: Payload) => Promise<void>;

          await probe.call(engine, handle);
        }
      }

      // SSH мог завершиться в момент входа в БД, пока сессии ещё нет
      // в реестре и обработчик потери туннеля не может её найти.
      if (target.via === 'ssh') {
        const lookup = sshSessions?.get as AnyFunction | undefined;
        const live = lookup?.call(sshSessions, sshSessionId as never) as Payload | null;

        if (!live || live.alive === false || live.projectId !== target.projectId
          || live.generation !== sshGeneration) {
          throw new DbSessionError('ssh_session_not_found', 'SSH-сессия уже закрыта.');
        }
      }
      if (test) {
        return null;
      }

      keep = true;
    } finally {
      secret.fill(0);

      if (!keep) {
        try {
          if (handle) {
            await closeDriver(engine, handle);
          }
        } finally {
          active.set(target.engine, (active.get(target.engine) ?? 1) - 1);
          channels.forEach(closeChannel);
        }
      }
    }
    const session: LiveSession = {
      id: randomUUID(),
      profile: structuredClone(target),
      engine,
      handle,
      channel,
      channels,
      sshSessionId: target.via === 'ssh' ? String(sshSessionId) : '',
      sshGeneration,
      agentAllowed: false,
      chatOnly,
      generation: 1,
      readOnlyActive: handle?.readOnlyActive === true,
      openedAt: new Date().toISOString(),
      runs: new Set(),
      alive: true,
      idleTimer: null,
    };
    sessions.set(session.id, session);
    resetIdle(session);
    emit('opened', session);

    return publicSession(session);
  }

  /**
   * Рабочий вход всегда публикует сессию. Проверка соединения доходит
   * до того же сервера без регистрации в списке и без выдачи доступа.
   */
  async function open(input: Login = {}): Promise<PublicDbSession> {
    const session = await connect(input);

    if (!session) {
      throw new DbSessionError('session_lost', 'Сессия не открыта.');
    }

    return session;
  }

  async function check(input: Login, test: 'database' | 'tunnel') {
    await connect(input, test);

    return { ok: true, test };
  }

  /**
   * Временные и открытые соединения освобождаются одинаково. Закрытие,
   * объявленное на самом handle, имеет приоритет над методом адаптера.
   */
  async function closeDriver(engine: Payload, handle: Payload | null) {
    const handleClose = handle?.close as (() => Promise<unknown>) | undefined;
    const engineClose = engine.close as ((handle: Payload | null) => unknown) | undefined;

    if (typeof handleClose === 'function') {
      await handleClose.call(handle);
    } else {
      await engineClose?.call(engine, handle);
    }
  }

  // Отзыв допуска касается только запусков агента. Закрытие соединения
  // останавливает все работы, в том числе запрос из человеческой консоли.
  async function cancelRuns(session: LiveSession, reason: string, agentOnly = false): Promise<void> {
    for (const run of [...session.runs]) {
      if (run.stopping || (agentOnly && !run.agent)) {
        continue;
      }

      const cancel = session.engine.cancel as
        ((handle: Payload | null, run: LiveRun) => unknown) | undefined;

      let outcome: { method?: string } | undefined;

      run.stopping = true;

      try {
        outcome = await cancel?.call(session.engine, session.handle, run) as typeof outcome;
      } catch {
        // Отзыв и очистка продолжаются и при синхронном отказе драйвера.
        // Поздний результат всё равно не пройдёт проверку поколения.
      }

      run.stopping = false;
      run.resolve?.({ ok: false, error: reason });

      if (!agentOnly || run.finished || outcome?.method === 'connection') {
        session.runs.delete(run);
      }
      if (session.alive && outcome?.method === 'connection') {
        await close(session.id, 'connection_reset');
      }
    }
  }

  async function close(idValue: string, reason = 'session_lost'): Promise<boolean> {
    const session = sessions.get(String(idValue || ''));
    if (!session) return false;
    sessions.delete(session.id);
    session.alive = false;
    session.agentAllowed = false;
    session.generation += 1;
    clearTimeout(session.grantTimer);
    delete session.chatAccess;
    cancelPending(session.id, reason);
    if (session.idleTimer) clearTimeout(session.idleTimer);

    try {
      await cancelRuns(session, reason);

      await closeDriver(session.engine, session.handle);
    } finally {
      active.set(session.profile.engine, (active.get(session.profile.engine) ?? 1) - 1);
      (session.channels?.length ? session.channels : [session.channel]).forEach(closeChannel);
    }
    emit('lost', session, { reason });
    return true;
  }

  async function closeAll(reason = 'session_lost'): Promise<void> {
    await Promise.all([...sessions.keys()].map((id) => close(id, reason)));
  }

  /**
   * Барьер меняется синхронно, до ожидания отмены драйвера. Таймер относится
   * к одному поколению допуска и не может отозвать последующее разрешение.
   */
  function revoke(session: LiveSession): Promise<void> {
    clearTimeout(session.grantTimer);
    delete session.chatAccess;
    session.agentAllowed = false;
    session.generation += 1;
    cancelPending(session.id, 'access_revoked');
    emit('access', session);

    return cancelRuns(session, 'access_revoked', true);
  }

  /**
   * Клиент инструмента выбирает метку и роль. Запрещаем неоднозначный
   * допуск, но разрешаем разным чатам свои соединения одного профиля.
   */
  function overlaps(session: LiveSession, chatKey?: string) {
    const { projectId, label, role } = session.profile;

    return [...sessions.values()].some((other) => {
      if (other === session || !other.alive || !other.agentAllowed
        || other.profile.projectId !== projectId || other.profile.label !== label
        || other.profile.role !== role) {
        return false;
      }

      const grant = other.chatAccess;

      if (!grant) {
        return !!chatKey;
      }

      return (!grant.expiresAt || Date.now() < grant.expiresAt) && (!chatKey || grant.chatKey === chatKey);
    });
  }

  /**
   * Проектный API остаётся совместимым с прежними подключениями. После привязки
   * к чату даже повторный вызов из старого окна не расширяет разрешение.
   */
  async function setAgentAccess(
    idValue: string,
    allowed: boolean,
  ): Promise<PublicDbSession | DbFailure> {
    const session = sessions.get(String(idValue || ''));

    if (!session?.alive) {
      return { ok: false, error: 'session_lost' };
    }
    if (allowed && session.chatOnly) {
      return { ok: false, error: 'chat_access_required' };
    }
    if (allowed && overlaps(session)) {
      return { ok: false, error: 'ambiguous_session' };
    }

    resetIdle(session);

    if (!allowed) {
      await revoke(session);
    } else {
      session.agentAllowed = true;
      session.generation += 1;
      emit('access', session);
    }

    return publicSession(session);
  }

  /**
   * Любая смена прав делает прежние подтверждения недействительными.
   * Переводим таймер на новое поколение с исходным абсолютным сроком.
   */
  function applyGrant(session: LiveSession, grant: ChatGrant) {
    clearTimeout(session.grantTimer);
    session.chatOnly = true;
    session.chatAccess = { ...grant };
    session.agentAllowed = true;
    session.generation += 1;

    if (grant.expiresAt) {
      const expected = session.generation;

      session.grantTimer = setTimeout(() => {
        if (session.alive && session.generation === expected) {
          void revoke(session);
        }
      }, Math.max(0, grant.expiresAt - Date.now()));
      session.grantTimer.unref?.();
    }

    resetIdle(session);
    emit('access', session);
  }

  /**
   * Разрешение выдаётся только на проверенном соединении чтения. Смена
   * получателя требует явного отзыва, гонку двух окон решает поколение.
   */
  function setChatAccess(id: string, generation: number, grant: ChatGrant): PublicDbSession {
    const session = sessions.get(id);

    if (!session?.alive || session.generation !== generation || session.agentAllowed) {
      throw new DbSessionError('session_lost', 'Состояние сессии изменилось.');
    }
    if (session.runs.size) {
      throw new DbSessionError('session_busy', 'Завершите текущий запрос перед выдачей доступа.');
    }
    if (session.profile.role !== 'read' || !session.readOnlyActive) {
      throw new DbSessionError('read_only_required', 'Нужно подключение только для чтения.');
    }
    if (grant.scope !== 'schema' && grant.scope !== 'read') {
      throw new DbSessionError('invalid_grant', 'Проверьте объём доступа.');
    }
    if (overlaps(session, grant.chatKey)) {
      throw new DbSessionError('ambiguous_session', 'Чату уже доступна другая сессия с этой меткой и ролью.');
    }

    applyGrant(session, grant);

    return publicSession(session);
  }

  /**
   * Старая карточка запуска или передачи не переносится в новый допуск.
   * Активное чтение агента отменяем, запрос человека продолжает работать.
   */
  async function changeChatScope(id: string, generation: number, scope: ChatGrant['scope']) {
    const session = sessions.get(id);
    const grant = session?.chatAccess;

    if (!session?.alive || !session.agentAllowed || !grant || session.generation !== generation
      || (grant.expiresAt && Date.now() >= grant.expiresAt)) {
      throw new DbSessionError('session_lost', 'Допуск изменился или истёк.');
    }
    if (scope !== 'schema' && scope !== 'read') {
      throw new DbSessionError('invalid_grant', 'Проверьте объём доступа.');
    }
    if (grant.scope !== scope) {
      applyGrant(session, { ...grant, scope });
      cancelPending(id, 'access_revoked');
      await cancelRuns(session, 'access_revoked', true);
    }

    return publicSession(session);
  }

  /**
   * Позднее завершение старого хода не срывает работу следующего.
   * Отзыв не затрагивает человеческую сессию и сам SSH-туннель.
   */
  function endTurn(chatKey: string, runId: string): void {
    for (const session of sessions.values()) {
      const grant = session.chatAccess;

      if (grant?.chatKey === chatKey && grant.duration === 'turn' && grant.runId === runId) {
        void revoke(session);
      }
    }
  }

  /**
   * В адресной сессии служебный KILL относится к единственной операции.
   * Пока не ответили и запрос, и его отмена, новый запуск отклоняется.
   */
  function trackRun(idValue: string, run: LiveRun): (() => void) | false {
    const session = sessions.get(String(idValue || ''));

    if (!session?.alive || (session.chatOnly && session.runs.size)) {
      return false;
    }

    session.runs.add(run);
    resetIdle(session);

    return () => {
      run.finished = true;

      if (!run.stopping) {
        session.runs.delete(run);
      }
    };
  }

  function internal(idValue: string): LiveSession | null {
    return sessions.get(String(idValue || '')) || null;
  }

  /**
   * Перед каждым действием проверяется и время: просроченный допуск
   * не работает, даже если обработчик таймера ещё ждёт очереди.
   */
  function accessible(session: LiveSession, projectId: string, chatKey: string, runId: string) {
    if (!session.alive || !session.agentAllowed || session.profile.projectId !== projectId) {
      return false;
    }

    const grant = session.chatAccess;

    if (!grant) {
      return !session.chatOnly;
    }

    return grant.chatKey === chatKey && (!grant.expiresAt || Date.now() < grant.expiresAt)
      && (grant.duration !== 'turn' || grant.runId === runId);
  }

  function listForAgent(projectId: string, chatKey = '', runId = ''): PublicDbSession[] {
    return [...sessions.values()].filter((session) => (
      accessible(session, projectId, chatKey, runId)
    )).map(publicSession);
  }

  /**
   * Скрытые сессии не влияют на выбор. Если у чата два соединения с одной
   * меткой и ролью, выбирать первое произвольно нельзя.
   */
  function findForAgent(projectId: string, label: string, role: string, chatKey = '', runId = '') {
    const matches = [...sessions.values()].filter((item) => (
      accessible(item, projectId, chatKey, runId)
        && item.profile.label === label && item.profile.role === role
    ));
    const session = matches.length === 1 ? matches[0] : null;

    return session ? { ...publicSession(session), handle: session.handle } : null;
  }

  // Упавший туннель уносит с собой все базы, что шли через него: соединение к ним
  // мертво, а живая вкладка обещала бы работающий доступ.
  const sshLost = (event: Payload) => {
    const type = (event?.type as string) || 'lost';
    const sshId = (event?.session as Payload | undefined)?.id || event?.id;

    if (type !== 'lost' || !sshId) return;

    for (const session of [...sessions.values()]) {
      if (session.sshSessionId === sshId) {
        void close(session.id, (event?.reason as string) || 'session_lost');
      }
    }
  };

  const listen = sshSessions?.on as AnyFunction | undefined;

  listen?.call(sshSessions, 'lost' as never, sshLost as never);
  const subscribe = sshSessions?.subscribe as
    ((listener: (event: Payload) => void) => (() => void)) | undefined;
  const unsubscribe = subscribe?.call(sshSessions, sshLost);

  return {
    prepareEngineReplace,
    open,
    check,
    close,
    closeAll,
    async dispose(reason = 'server_shutdown') {
      await closeAll(reason);
      unsubscribe?.();
      (sshSessions?.off as AnyFunction | undefined)?.call(
        sshSessions,
        'lost' as never,
        sshLost as never,
      );
    },
    setAgentAccess,
    setChatAccess,
    changeChatScope,
    endTurn,
    trackRun,
    list: () => [...sessions.values()].map(publicSession),
    get: (id: string) => {
      const session = internal(id);

      return session ? publicSession(session) : null;
    },
    find: (id: string) => internal(id),
    current: (id: string) => internal(id),
    listForAgent,
    findForAgent,
    subscribe(listener: (event: Payload) => void) {
      events.on('change', listener);
      return () => events.off('change', listener);
    },
  };
}

export default createDbSessionManager;
