import type { ChatHistoryWriter } from './historyWriter.ts';
import type { ModelRef } from './modelRef.ts';
import { resolveInboxTriageTarget } from '../inbox/triage.ts';
import { applyChatSpeed } from './speed.ts';
import { parseGeneratedTitle, titlePrompt, titleSchema } from './titlePrompt.ts';
import { readTitleSettings } from './titleSettings.ts';

const TIMEOUT_MS = 45_000;

interface TitleRequest {
  chatKey: string;
  generation: string;
  provisional: string;
  message: string;
  modelRef: ModelRef;
}

interface TitlePorts {
  writer: Pick<ChatHistoryWriter, 'mutateChat'>;
  config: Record<string, unknown>;
  settings: () => unknown;
  modelsRegistry: () => Promise<unknown>;
  executorResolver: (provider: string) => Promise<unknown>;
  warn: () => void;
}

/**
 * Жизненный цикл названия независим от живой сессии, повтора и остановки основного хода.
 * Право на запуск выдаёт только квитанция записи первого вопроса под блокировкой чата.
 */
export function createChatTitles(ports: TitlePorts) {
  const active = new Map<string, AbortController>();
  let closed = false;

  /**
   * Только одноразовый текстовый транспорт. Никаких настроек основного запуска,
   * вложений, правил проекта, инструментов или перехода на запасного исполнителя.
   */
  async function generate(request: TitleRequest, signal: AbortSignal) {
    const settings = readTitleSettings(ports.settings());

    if (!settings.enabled || signal.aborted) {
      return;
    }

    const target = await resolveInboxTriageTarget({
      modelRef: settings.modelRef ?? request.modelRef,
      modelsRegistry: ports.modelsRegistry,
      executorResolver: ports.executorResolver,
    });

    if (signal.aborted || !target.ok || !target.ref || !target.model || target.model.nonChat
      || !target.executor?.runUntrusted) {
      return;
    }

    const levels = target.model.efforts || [];

    if (settings.effort && !levels.includes(settings.effort)) {
      return;
    }

    const effort = settings.effort || (levels.includes('low') ? 'low' : undefined);
    const providerSettings = applyChatSpeed(target.executor, target.model, settings.speed || null, {});
    const result = await target.executor.runUntrusted({
      config: ports.config,
      model: target.ref.model,
      message: titlePrompt(request.message),
      outputSchema: titleSchema,
      effort,
      providerSettings,
      signal,
      timeoutMs: TIMEOUT_MS,
    });
    const title = parseGeneratedTitle(result?.reply);

    if (signal.aborted || !title || title === request.provisional) {
      return;
    }

    // Сверяем подпись внутри той же очереди, куда попадают переименование и очистка.
    // Служебное уточнение имени не меняет порядок чатов и состояние прочтения.
    await ports.writer.mutateChat(request.chatKey, (chat, exists) => {
      if (!exists || signal.aborted || chat.manualTitle || chat.taskId
        || (chat.historyClearId || '') !== request.generation
        || chat.title !== request.provisional || chat.autoTitle !== request.provisional
        || !readTitleSettings(ports.settings()).enabled) {
        return null;
      }

      return { title, autoTitle: title };
    }, { keepOrder: true });
  }

  function cancel(chatKey: string) {
    active.get(chatKey)?.abort();
    active.delete(chatKey);
  }

  /**
   * Ошибка вспомогательного запроса оставляет отрывок вопроса. В журнал не выводим
   * исходный текст, ответ модели и диагностику транспорта с возможным эхом запроса.
   */
  function start(request: TitleRequest) {
    if (closed || !request.message.trim()) {
      return;
    }

    cancel(request.chatKey);

    const job = new AbortController();
    const signal = AbortSignal.any([job.signal, AbortSignal.timeout(TIMEOUT_MS)]);

    active.set(request.chatKey, job);
    void generate(request, signal).catch(() => {
      if (!signal.aborted) {
        ports.warn();
      }
    }).finally(() => {
      if (active.get(request.chatKey) === job) {
        active.delete(request.chatKey);
      }
    });
  }

  function close() {
    closed = true;

    for (const id of active.keys()) {
      cancel(id);
    }
  }

  return {
    start,
    cancel,
    close,
  };
}
