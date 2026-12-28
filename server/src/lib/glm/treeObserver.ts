import { createHash } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { recordOrEmpty } from '../../../../shared/lib/objects.ts';
import { openDeepSeekStream } from '../deepseek/serverEvents.ts';
import type { DeepSeekWireFrame } from '../deepseek/serverEvents.ts';
import type { DeepSeekWebClient } from '../deepseek/serverClient.ts';
import { deepSeekToolResultStep, deepSeekToolStep } from '../deepseek/steps.ts';
import type { ChatStep } from '../chat/streamSteps.ts';
import { createGlmNativeGuard } from './nativeGuard.ts';
import type { NativeGateIdentity } from './nativeGuard.ts';
import { glmAccessError } from './env.ts';
import { createGlmChildPresentation } from './childPresentation.ts';

interface ObservedJob {
  parent?: string;
  directBash: boolean;
}

interface SessionState {
  id: string;
  address: Record<string, unknown>;
  parent?: string;
  cursor: number;
  terminal: boolean;
  jobs: Map<string, ObservedJob>;
  turn?: number;
  queue: Promise<void | false>;
  close?: () => void;
  presentation?: ReturnType<typeof createGlmChildPresentation>;
}
/**
 * Id ребёнка имеет отдельное пространство; корневые id сохраняют прежний контракт ленты.
 * Хэш не содержит путей, текста или аргументов модели.
 */
function childStepId(sessionId: string, turn: unknown, id: unknown): string {
  return `glm_${createHash('sha256').update(JSON.stringify([sessionId, turn, id])).digest('hex')}`;
}
/**
 * Наблюдает только проверенные рёбра дерева текущего запуска.
 * Полный журнал восстанавливается до live suffix, сохраняя изоляцию root reply и context.
 */
export function createGlmTreeObserver(options: NativeGateIdentity & {
  client: DeepSeekWebClient;
  sessionId: string;
  signal: AbortSignal;
  workTools: readonly string[];
  rawMcpTools?: readonly string[];
  hostServer?: string;
  onStep: (step: ChatStep) => void;
  onProgress: (tokens: number) => void;
  onFailure: (error: Error) => void;
  openStream?: typeof openDeepSeekStream;
}) {
  const guard = createGlmNativeGuard({ ...options, rootSessionId: options.sessionId });
  const states = new Map<string, SessionState>();
  const links = new Map<string, Record<string, unknown>>();
  const catalog = new Map<string, string>();
  let closed = false;
  let tokens = 0;
  let failure: Error | undefined;
  const root: SessionState = {
    id: options.sessionId,
    address: { kind: 'session', sessionId: options.sessionId },
    cursor: -1,
    terminal: false,
    jobs: new Map(),
    queue: Promise.resolve(),
  };

  states.set(root.id, root);
  /**
   * Ошибка наблюдения не разрешает повторить уже отправленный prompt.
   * Внешний owner отменит корень и завершит принадлежащий ему runtime.
   */
  function fail(error: unknown): void {
    if (closed || failure) {
      return;
    }

    failure = error instanceof Error ? error : new Error(String(error));
    options.onFailure(failure);
  }
  /**
   * Открывает follow лишь после совпадения native ссылки с каталогом родителя.
   * Дети прошлого launch остаются историей и не получают новую подписку исполнения.
   */
  function discover(): void {
    for (const [childId, link] of links) {
      if (states.has(childId) || catalog.get(childId) !== link.parentSessionId) {
        continue;
      }

      const parent = states.get(String(link.parentSessionId));

      if (!parent || childId === root.id || !['one-shot', 'continuable'].includes(String(link.mode))) {
        throw new Error('Повреждена родительская связь GLM');
      }

      const parentCall = parent.id === root.id ? String(link.parentCallId)
        : childStepId(parent.id, link.parentTurn, link.parentCallId);
      const state: SessionState = {
        id: childId,
        address: {
          kind: 'subagent',
          parentSessionId: parent.id,
          childSessionId: childId,
          mode: link.mode,
        },
        parent: parentCall,
        cursor: -1,
        terminal: false,
        jobs: new Map(),
        queue: Promise.resolve(),
      };

      states.set(childId, state);
      state.presentation = createGlmChildPresentation({
        id: (turn, id) => childStepId(childId, turn, id),
        emit: (step) => options.onStep({ ...step, parent: parentCall }),
        usage: (value) => {
          tokens += value;
          options.onProgress(tokens);
        },
      });

      const stream = (options.openStream ?? openDeepSeekStream)({
        client: options.client,
        endpoint: 'session/follow',
        stream: 'subagent',
        args: { request: { address: state.address, assistantStream: true } },
        onItem: (item) => enqueue(state, item),
        onClose: (error) => {
          if (!state.terminal) {
            fail(error);
          }
        },
      });

      state.close = stream.close;
      void stream.ready.catch(fail);
    }
  }
  /**
   * Дочерняя лента получает только события после native ready текущего launch.
   * Каждая session ведёт cursor; унаследованный seed не публикуется вторично.
   */
  function event(state: SessionState, raw: Record<string, unknown>): void | false {
    const seq = Number(raw.seq);

    if (!Number.isSafeInteger(seq) || seq <= state.cursor) {
      return false;
    }
    if (seq !== state.cursor + 1) {
      throw new Error('В потоке GLM пропущено событие');
    }

    state.cursor = seq;

    if (guard.inspect(state.id, raw) === false) {
      return false;
    }

    const data = recordOrEmpty(raw.data);

    if (raw.type === 'turn/start') {
      state.turn = Number(data.turn);
    }

    if (raw.type === 'grigdesk/glm-delegation' && data.launchId === options.launchId
      && guard.isReady(state.id)) {
      if (data.parentSessionId !== state.id || typeof data.childSessionId !== 'string'
        || typeof data.parentCallId !== 'string' || !Number.isSafeInteger(data.parentTurn)
        || data.version !== 1 || !['one-shot', 'continuable'].includes(String(data.mode))
        || links.has(data.childSessionId)
        || states.has(data.childSessionId)
        || !guard.isDelegation(state.id, Number(data.parentTurn), data.parentCallId)) {
        throw new Error('Повреждён дескриптор делегирования GLM');
      }

      links.set(data.childSessionId, data);
    }
    if (raw.type === 'subagent/catalog' && guard.isReady(state.id)) {
      catalog.set(String(data.childId), state.id);
    }

    discover();

    if (guard.isReady(state.id) && data.owner === state.id && typeof data.jobId === 'string') {
      if (raw.type === 'job/registered') {
        const toolCall = recordOrEmpty(data.toolCall);
        const callId = toolCall.rootCallId;
        const parent = typeof callId === 'string' && state !== root && state.turn !== undefined
          ? childStepId(state.id, state.turn, callId) : callId;
        const directBash = data.kind === 'bash' && typeof callId === 'string' && toolCall.callId === callId;

        state.jobs.set(data.jobId, { parent: typeof parent === 'string' ? parent : state.parent, directBash });
      }
      const job = state.jobs.get(data.jobId);

      if (raw.type === 'job/settled' && job) {
        const jobDetail = typeof data.detail === 'string' ? data.detail : '';

        state.jobs.delete(data.jobId);

        options.onStep({
          k: 'note',
          parent: job.parent,
          jobId: data.jobId,
          jobStatus: data.status,
          ...(job.directBash ? { name: 'Bash', jobDetail } : {}),
          level: data.status === 'completed' ? 'info' : 'warn',
          text: [data.label, data.status, data.detail].filter((part) => typeof part === 'string').join(' · '),
        });
      }
    }

    if (!guard.isReady(state.id) || state.id === root.id) {
      return;
    }

    const emit = (step: ChatStep) => options.onStep({ ...step, parent: state.parent });
    const stepId = (id: unknown) => childStepId(state.id, data.turn, id);

    if (raw.type === 'turn/start') {
      state.terminal = false;
    }
    if (raw.type === 'tool/call') {
      emit(deepSeekToolStep(String(data.name), JSON.parse(String(data.arguments)), stepId(data.callId)));
    }
    if (raw.type === 'tool/result') {
      const step = deepSeekToolResultStep(data);

      emit({ ...step, id: stepId(step.id) });
    }
    if (raw.type === 'assistant/message' || raw.type === 'assistant/attempt') {
      state.presentation?.message(data);
    }
    if (raw.type === 'turn/end') {
      state.presentation?.flush();
      state.terminal = true;
      const reason = recordOrEmpty(data.reason);

      if (typeof reason.kind === 'string' && reason.kind !== 'completed') {
        const error = recordOrEmpty(reason.error);

        emit({
          k: 'note',
          level: 'warn',
          text: typeof error.message === 'string' ? error.message : `Субагент завершился: ${reason.kind}`,
        });
      }
    }
  }
  /**
   * Snapshot ограничен страницей: ранние записи догружаются при неизменном cursor cut.
   * Очередь удерживает live suffix до окончания пагинации, без гонки двух обработчиков.
   */
  async function consume(state: SessionState, item: DeepSeekWireFrame): Promise<void | false> {
    if (item.type === 'snapshot') {
      const header = recordOrEmpty(item.header);

      if (header.id !== state.id) {
        throw new Error('Подписка GLM вернула другую сессию');
      }

      let records = Array.isArray(item.records) ? item.records.map(recordOrEmpty) : [];
      let more = item.hasMore === true;
      const cursor = Number(item.cursor);

      while (more) {
        const beforeSeq = Number(recordOrEmpty(records[0]?.event).seq);
        const page = recordOrEmpty(await options.client.rpc('session/page', {
          request: {
            address: state.address,
            throughSeq: cursor,
            beforeSeq,
            maxMessages: 100
          },
        }, 30000, options.signal));
        const previous = Array.isArray(page.records) ? page.records.map(recordOrEmpty) : [];

        if (!previous.length || Number(recordOrEmpty(previous[0]?.event).seq) >= beforeSeq) {
          throw new Error('История GLM не продвигается при чтении');
        }

        records = [...previous, ...records];
        more = page.hasMore === true;
      }
      for (const record of records) {
        event(state, recordOrEmpty(record.event));
      }

      if (!Number.isSafeInteger(cursor) || cursor !== state.cursor) {
        throw new Error('Snapshot GLM содержит неполную историю');
      }

      const values = recordOrEmpty(recordOrEmpty(item.projections).values);
      const entries = Array.isArray(values.subagentCatalog) ? values.subagentCatalog.map(recordOrEmpty) : [];

      for (const entry of entries) {
        catalog.set(String(entry.id), state.id);
      }

      discover();

      if (guard.isReady(state.id)) {
        state.presentation?.baseline(recordOrEmpty(item.assistantStream).activeAttempt);
      }
    }
    else if (item.type === 'event') {
      return event(state, recordOrEmpty(item.event));
    } else if (item.type === 'assistant-stream' && guard.isReady(state.id)) {
      state.presentation?.frame(recordOrEmpty(item.frame));
    }
  }

  /**
   * Сохраняет порядок событий каждой сессии и сообщает, можно ли публиковать кадр.
   * Ошибка завершает наблюдение до публикации кадра, который её вызвал.
   */
  function enqueue(state: SessionState, item: DeepSeekWireFrame): Promise<void | false> {
    state.queue = state.queue.then(() => failure ? false : consume(state, item)).catch((error): false => {
      fail(error);

      return false;
    });

    return state.queue;
  }
  /**
   * До prompt ждём только ready текущего launch, а не старую запись resume.
   * Отсутствующий plugin обнаруживает сервер независимо от самого plugin.
   */
  async function ready(): Promise<void> {
    const deadline = Date.now() + 10000;

    while (!guard.isReady(root.id) && !failure && !options.signal.aborted && Date.now() < deadline) {
      await pause(20);
    }

    if (failure) {
      throw failure;
    }
    if (options.signal.aborted) {
      throw Object.assign(new Error('GLM остановлен'), { stopped: true });
    }
    if (!guard.isReady(root.id)) {
      throw glmAccessError('glm_policy_gate_missing', 'Runtime GLM не подтвердил обязательную проверку.');
    }
  }
  /**
   * После ответа корня сохраняем наблюдение за его детьми и задачами.
   * Активную работу может остановить хозяин хода тем же сигналом отмены.
   */
  async function drain(): Promise<void> {
    const discoveryDeadline = Date.now() + 30_000;

    while (!failure && !options.signal.aborted) {
      await Promise.all([...states.values()].map((state) => state.queue));
      const undiscovered = [...links.keys()].some((id) => !states.has(id));

      if ([...states.values()].every((state) => !state.jobs.size && (state === root || state.terminal))
        && !undiscovered) {
        return;
      }
      if (undiscovered && Date.now() >= discoveryDeadline) {
        break;
      }

      await pause(50, undefined, { signal: options.signal }).catch(() => { });
    }

    if (!failure && options.signal.aborted) {
      throw Object.assign(new Error('GLM остановлен'), { stopped: true });
    }

    throw failure ?? glmAccessError('glm_tree_incomplete', 'Не подтверждено завершение дерева GLM.');
  }

  return {
    observe: (item: DeepSeekWireFrame) => enqueue(root, item),
    approve: guard.approve,
    ready,
    drain,
    close() {
      closed = true;

      for (const state of states.values()) {
        state.close?.();
      }
    },
  };
}
