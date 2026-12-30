import { createHash, randomUUID } from 'node:crypto';

import { canonicalJson } from '../../../shared/lib/canonicalJson.ts';
import {
  ArbiterConversationError,
  arbiterRecord,
  arbiterText,
  decodeHumanIntent,
  decodeArbiterAction,
  decodeStopIdentity,
  decodeStageIdentity,
  invalidateDecision,
  sameStop,
} from '../../../shared/pipeline/arbiterConversation.ts';
import type {
  ArbiterCapabilities,
  ArbiterConversation,
  ArbiterOperation,
  IntentKind,
  StopIdentity,
} from '../../../shared/pipeline/arbiterConversation.ts';
import { ARBITER_TURN_LIMIT_MS, addRunnerMessage, runArbiterConversation }
  from './arbiterConversationRunner.ts';
import type { PreparedArbiterRun } from './arbiterConversationRunner.ts';
import type { ArbiterConversationStore } from './arbiterConversationStore.ts';
import type { ArbiterStopContext } from './arbiterStopContext.ts';
import { ARBITER_ACTOR } from './factoryArbiter.ts';
import { nextAutomaticReview } from './arbiterAutomaticReview.ts';
import type { ArbiterSettings } from './factoryArbiter.ts';
import type { ArbiterGate, GateContext, GateDecision } from './arbiterGate.ts';
import type { FactoryArbiterLive } from './factoryArbiterLive.ts';
import { FactoryLaunchAdmissionError, type FactoryAdmissionReference, type FactoryLaunchAdmission }
  from './factoryLaunchAdmission.ts';

export interface ConversationAck {
  conversationId: string;
  operationId: string;
  revision: number;
  operation: ArbiterOperation;
  completion: Promise<void>;
}

export interface ArbiterAutomation {
  settings: () => ArbiterSettings;
  withLock: (task: string, action: () => Promise<void>) => Promise<void>;
  verify: (identity: StopIdentity) => Promise<string | null>;
  gate: Pick<ArbiterGate, 'read' | 'apply' | 'recover'>;
  prepareGate: (settings: ArbiterSettings) =>
    Promise<(prompt: string, signal: AbortSignal) => Promise<GateDecision>>;
}

interface AutomaticTurn {
  settings: ArbiterSettings;
  gate?: { context: GateContext; decision?: GateDecision };
}

export interface ConversationServiceDeps {
  store: ArbiterConversationStore;
  automation?: ArbiterAutomation;
  factoryAdmission?: FactoryLaunchAdmission;
  readContext: (task: string) => Promise<ArbiterStopContext | null>;
  capabilities: (context: ArbiterStopContext) => Promise<ArbiterCapabilities>;
  prepareRun: (
    context: ArbiterStopContext,
    mode: { automatic: boolean; autoApply: boolean },
  ) => Promise<PreparedArbiterRun>;
  live?: FactoryArbiterLive;
  onError?: (error: unknown) => void;
  apply?: (
    doc: ArbiterConversation,
    operation: ArbiterOperation,
    controller: AbortController,
    enabled?: () => boolean
  ) => Promise<void>;
  resume?: (
    doc: ArbiterConversation,
    operation: ArbiterOperation,
    payload: Record<string, unknown>
  ) => Promise<void>;
  validateResume?: (doc: ArbiterConversation, payload: Record<string, unknown>) => Promise<void>;
  recoverApply?: (doc: ArbiterConversation) => Promise<void>;
  observe?: (doc: ArbiterConversation) => Promise<void>;
  owner?: (identity: StopIdentity) => Promise<'present' | 'absent' | 'unknown'>;
  turnTimeoutMs?: number;
}

/**
 * Ручной повтор начинает только новый читающий ход. Прерванное применение
 * или неподтверждённое решение требует отдельной сверки с движком.
 */
function canRetryRead(doc: ArbiterConversation) {
  const last = doc.operations.at(-1);

  return doc.state === 'interrupted' && last?.outcome === 'failed'
    && ['start', 'discuss', 'diagnose'].includes(last.kind);
}

export class ArbiterConversationService {
  readonly store: ArbiterConversationStore;

  private readonly deps: ConversationServiceDeps;

  private readonly admissions = new Map<string, Promise<unknown>>();

  private readonly jobs = new Map<string, {
    completion: Promise<void>;
    controller: AbortController;
    kind: ArbiterOperation['kind'];
    operationId: string;
    execution?: Promise<unknown>;
  }>();

  private readonly continuations = new Set<Promise<void>>();

  private closed = false;

  constructor(deps: ConversationServiceDeps) {
    this.deps = deps;
    this.store = deps.store;
  }

  /**
   * Startup завершает потерянные читающие ходы без повторного вызова модели.
   * Незавершённое применение сначала сверяется с immutable receipt.
   */
  async recover() {
    if (this.deps.owner) {
      await this.store.reconcileOwners(this.deps.owner);
    }

    for (const doc of await this.store.list()) {
      if (doc.state === 'applying' && doc.identity.stop === 'gate') {
        await this.deps.automation?.gate.recover(doc);
      } else if (doc.state === 'applying') {
        await this.deps.recoverApply?.(doc);
      } else if (doc.state === 'analyzing') {
        await this.interruptRead(doc, 'interrupted',
          'Разбор прерван перезапуском сервера. История сохранена; повторите разбор явно.');
      }

      if (doc.operations.some((row) => row.kind === 'resume'
        && ['queued', 'running'].includes(row.outcome))) {
        await this.store.update(doc.identity.task, doc.id, (latest) => {
          for (const row of latest.operations) {
            if (row.kind === 'resume' && ['queued', 'running'].includes(row.outcome)) {
              row.outcome = 'unknown';
              row.error = 'interrupted';
              row.updatedAt = new Date().toISOString();
            }
          }

          addRunnerMessage(latest, 'system',
            'Подтверждение повторного запуска прервано перезапуском. Проверьте состояние; '
            + 'при необходимости повторите только запуск.');
        });
      }
    }
  }

  /**
   * Оставшийся без job читающий ход не должен навсегда блокировать окно состоянием analyzing.
   * После восстановления диска фиксируется отказ; повтор модели остаётся явным действием.
   */
  private async interruptRead(doc: ArbiterConversation, code: string, message: string) {
    await this.store.update(doc.identity.task, doc.id, (latest) => {
      if (latest.state !== 'analyzing') {
        return;
      }

      latest.state = 'interrupted';
      latest.result = null;

      for (const row of latest.operations.filter((row) => ['queued', 'running'].includes(row.outcome))) {
        row.outcome = 'failed';
        row.error = code;
        row.updatedAt = new Date().toISOString();
      }

      for (const row of latest.messages.filter((row) => row.status === 'partial')) {
        row.status = 'interrupted';
        row.revision = latest.revision + 1;
      }

      addRunnerMessage(latest, 'system', message);
    });
  }

  /**
   * GET сверяет текущую остановку и поддержку выбранного runtime без создания pin или диалога.
   * История и задачи не перезапускаются от открытия окна.
   */
  async current(task: string) {
    const context = await this.deps.readContext(task);

    if (!context) {
      return {
        identity: null,
        conversationId: null,
        capabilities: null
      };
    }

    const capabilities = await this.deps.capabilities(context);
    // У отказа подготовки ещё нет хода. Пустая запись из прежней версии
    // не должна скрывать кнопки первого запуска и досрочного авторазбора.
    const doc = (await this.store.list(task)).find((row) =>
      row.operations.length && sameStop(row.identity, context.identity));
    const review = doc && nextAutomaticReview(doc);
    const settings = review ? this.deps.automation?.settings() : null;

    return {
      identity: context.identity,
      conversationId: doc?.id || null,
      revision: doc?.revision || 0,
      state: doc?.state || 'idle',
      ...(settings?.auto && settings.autoApply ? { nextAutoReview: review } : {}),
      ...(doc && canRetryRead(doc) ? { canRetryRead: true } : {}),
      capabilities,
      summary: doc?.result?.summary || null,
    };
  }

  start(task: string, body: unknown, automatic = false) {
    return this.submit(task, null, 'start', body, automatic);
  }

  /**
   * Этот вход доступен только наблюдателю. Клиент не может объявить свой запрос
   * автоматическим или прислать готовый ответ на ворота от имени модели.
   */
  startGate(task: string, head: string) {
    return this.admit(task, () => {
      const accept = () => this.acceptGate(task, head);

      return this.deps.factoryAdmission ? this.acceptWithFactoryAdmission(task, accept) : accept();
    });
  }

  /**
   * Для каждого визита проверяем исходный документ и сохраняем отдельный ход.
   * Повтор обхода уже разобранных ворот возвращает прежний результат без вызова модели.
   */
  private async acceptGate(task: string, head: string) {
    const port = this.deps.automation;
    const settings = port?.settings();

    if (!port || !settings?.autoGates || this.closed || this.jobs.has(task)) {
      throw new ArbiterConversationError('not_arbitrable', 'Разбор ворот недоступен.', 409);
    }

    const context = await port.gate.read(task);

    if (context.identity.stageHeadHash !== head) {
      throw new ArbiterConversationError('stale_stop', 'Ворота изменились.', 409);
    }

    const refusal = await port.verify(context.identity);

    if (refusal) {
      throw new ArbiterConversationError('runtime_unsupported', refusal, 409);
    }

    const review = await port.prepareGate(settings);

    if (this.closed || canonicalJson(port.settings()) !== canonicalJson(settings)) {
      throw new ArbiterConversationError('automation_disabled', 'Настройки арбитра изменились.', 409);
    }

    const doc = await this.store.create(context.identity, {
      status: 'supported',
      message: '',
      targets: [],
    }, true);

    if (doc.operations.length) {
      return this.ack(doc, doc.operations.at(-1)!);
    }

    const operation = this.operation('start', randomUUID(), context.basisHash);
    const started = await this.store.update(task, doc.id, (latest) => {
      latest.state = 'analyzing';
      latest.operations.push(operation);
      addRunnerMessage(latest, 'system', 'Арбитр сверяет документ этапа с заданием.', operation.id);
    });
    const gate: NonNullable<AutomaticTurn['gate']> = { context };

    return this.launchRead(started, operation, true, async (controller, onExecution) => {
      const { signal } = controller;
      const deadline = setTimeout(() => controller.abort(), this.deps.turnTimeoutMs ?? ARBITER_TURN_LIMIT_MS);

      try {
        signal.throwIfAborted();

        const cancelled = new Promise<never>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
        const execution = review(context.prompt, signal);

        onExecution(execution);

        const decision = await Promise.race([execution, cancelled]);
        const verdict = decision.decision === 'approved' ? 'Принять' : 'Вернуть на доработку';

        await this.store.update(task, doc.id, (latest) => {
          signal.throwIfAborted();

          const saved = latest.operations.at(-1)!;

          saved.outcome = 'completed';
          saved.updatedAt = new Date().toISOString();
          latest.state = 'awaiting_user';
          addRunnerMessage(latest, 'arbiter', verdict + '. ' + decision.reason, saved.id);
        });
        gate.decision = decision;
      } catch (error) {
        const code = error instanceof ArbiterConversationError ? error.code
          : signal.aborted ? 'interrupted' : 'model_failed';

        await this.interruptRead(started, code, signal.aborted
          ? 'Разбор ворот прерван. Решение не применено.'
          : 'Не удалось получить решение арбитра. Проверьте ворота вручную.');
      } finally {
        clearTimeout(deadline);
      }
    }, { settings, gate });
  }

  /**
   * Все входы используют одну per-task admission, включая watcher и две вкладки.
   * Повтор requestId сверяется раньше stale check и не создаёт второго эффекта.
   */
  submit(task: string, conversationId: string | null, kind: IntentKind, body: unknown, automatic = false) {
    return this.admit(task, async (): Promise<ConversationAck> => {
      if (this.closed) {
        throw new ArbiterConversationError('server_restarting', 'Сервер завершает работу.', 503);
      }

      const fields = kind === 'start' ? [] : kind === 'resume'
        ? ['applyOperationId', 'acceptedEvent', 'expectedCurrentStage'] : ['decisionRevision'];
      const raw = arbiterRecord(
        body,
        ['requestId', ...(kind === 'resume' ? [] : ['expectedStop']), ...fields],

        kind === 'discuss' ? ['text', 'questionId', 'optionId', 'customAnswer']
          : kind === 'apply' ? ['proposalId', 'customAction', 'originalProposalId']
            : kind === 'diagnose' ? ['proposalId']
              : kind === 'start' && !automatic ? ['decisionRevision'] : []
      );

      const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

      if (typeof raw.requestId !== 'string' || !uuid.test(raw.requestId)) {
        throw new ArbiterConversationError('invalid_request', 'Нужен UUID запроса.');
      }

      const fingerprint = createHash('sha256').update(canonicalJson({
        kind,
        conversationId,
        body: raw
      }))
        .digest('hex');
      const documents = await this.store.list(task);

      for (const existing of documents) {
        const operation = existing.operations.find((row) => row.requestId === raw.requestId);

        if (operation) {
          if (operation.fingerprint !== fingerprint) {
            throw new ArbiterConversationError(
              'request_conflict',
              'Этот запрос уже принят с другим содержимым.',
              409
            );
          }

          return this.ack(existing, operation);
        }
      }

      const accept = () => this.acceptIntent(
        task, conversationId, kind, raw, automatic, documents, fingerprint,
      );

      if (!this.deps.factoryAdmission) {
        return accept();
      }

      return this.acceptWithFactoryAdmission(task, accept);
    });
  }

  /**
   * Допуск выдаётся только после exact lookup прежнего ACK и до первого эффекта.
   * Job сохраняет ту же ссылку до записи исхода, включая вложенный resume.
   */
  private async acceptWithFactoryAdmission(task: string, accept: () => Promise<ConversationAck>) {
    const admission = this.deps.factoryAdmission!;
    let reference: FactoryAdmissionReference | undefined;
    let transferred = false;

    try {
      reference = admission.retain(task);

      const ack = await reference.run(accept);

      void ack.completion.finally(reference.release).catch(() => {});
      transferred = true;

      return ack;
    } catch (error) {
      if (error instanceof FactoryLaunchAdmissionError) {
        throw new ArbiterConversationError(error.code, 'Запуск временно закрыт.', error.status);
      }

      throw error;
    } finally {
      if (!transferred) {
        reference?.release();
      }
    }
  }

  /**
   * Новый запрос может читать capabilities и менять журнал только под допуском.
   * Исход уже принятого UUID обрабатывается входом submit до этой ветки.
   */
  private async acceptIntent(task: string, conversationId: string | null, kind: IntentKind,
    raw: Record<string, unknown>, automatic: boolean, documents: ArbiterConversation[], fingerprint: string,
  ): Promise<ConversationAck> {
    if (this.jobs.has(task)) {
      throw new ArbiterConversationError('conversation_busy', 'Разбор или действие уже выполняется.', 409);
    }

    let doc = conversationId ? await this.store.read(task, conversationId) : null;

    if (conversationId && !doc) {
      throw new ArbiterConversationError('not_found', 'Разбор не найден.', 404);
    }

    if (kind === 'resume') {
      if (!doc || !this.deps.resume) {
        throw new ArbiterConversationError('not_available', 'Повтор запуска недоступен.', 409);
      }

      return this.launchResume(doc, raw, fingerprint);
    }

    const expected = decodeStopIdentity(raw.expectedStop);
    const context = await this.deps.readContext(task);

    if (expected.task !== task || !context || !sameStop(expected, context.identity)
      || (doc && !sameStop(doc.identity, expected))) {
      throw new ArbiterConversationError('stale_stop', 'Остановка уже изменилась. Откройте текущую.', 409);
    }

    const retryRead = kind === 'start' && raw.decisionRevision !== undefined;

    if ((automatic || retryRead) && !doc) {
      doc = documents.find((row) => sameStop(row.identity, context.identity)) || null;
    }

    if (retryRead && (!doc || !canRetryRead(doc) || doc.decisionRevision !== raw.decisionRevision)) {
      throw new ArbiterConversationError('stale_decision', 'Прерванный разбор уже изменился.', 409);
    }

    const settings = automatic && kind === 'start' ? this.deps.automation?.settings() : null;
    const turn = settings?.auto && settings.autoApply ? { settings } : undefined;
    const review = doc?.operations.length ? nextAutomaticReview(doc) : 'decision';

    if (automatic && doc?.operations.length && !(turn && review)) {
      return this.ack(doc, doc.operations.at(-1)!);
    }

    // Проверяем закреплённый движок и до первого платного хода. Иначе на
    // старой поставке разбор уже потрачен, а применить его после перепривязки нельзя.
    if (turn) {
      const refusal = await this.deps.automation!.verify(context.identity);

      if (refusal) {
        throw new ArbiterConversationError('runtime_unsupported', refusal, 409);
      }
    }

    const capabilities = await this.deps.capabilities(context);

    doc ||= await this.store.create(context.identity, capabilities, automatic);

    if (kind !== 'start' && (raw.decisionRevision !== doc.decisionRevision
      || !Number.isSafeInteger(raw.decisionRevision))) {
      throw new ArbiterConversationError('stale_decision', 'Варианты решения уже изменились.', 409);
    }

    const payload = Object.fromEntries(Object.entries(raw).filter(([key]) =>
      !['requestId', 'expectedStop', 'decisionRevision', 'originalProposalId'].includes(key)));
    const intent = kind === 'start' ? {} : decodeHumanIntent(kind, payload);
    let humanText = '';
    let answeredQuestion: ArbiterOperation['answeredQuestion'];

    if (kind === 'discuss') {
      const discussion = this.discussion(doc, intent);

      humanText = discussion.text;
      answeredQuestion = discussion.answeredQuestion;
    } else if (kind === 'diagnose') {
      const proposal = doc.result?.proposals.find((row) => row.id === intent.proposalId);

      if (!proposal || proposal.kind !== 'diagnose') {
        throw new ArbiterConversationError('proposal_unknown', 'Вариант диагностики уже недоступен.', 409);
      }

      humanText = `Дополнительная диагностика: ${proposal.diagnosticInstruction}`;
    }

    if (kind === 'apply') {
      return this.launchApply(doc, raw, fingerprint, capabilities);
    }

    if (settings && !settings.auto) {
      throw new ArbiterConversationError('automation_disabled', 'Авторазбор выключен.', 409);
    }

    const prepared = await this.deps.prepareRun(context, { automatic, autoApply: Boolean(turn) });

    if (settings && canonicalJson(settings) !== canonicalJson(this.deps.automation!.settings())) {
      throw new ArbiterConversationError('automation_disabled', 'Настройки арбитра изменились.', 409);
    }

    if (turn && !prepared.assignment) {
      throw new ArbiterConversationError('arbiter_task_unavailable', 'Нет исходного задания попытки.', 409);
    }

    if (this.closed) {
      throw new ArbiterConversationError('server_restarting', 'Сервер завершает работу.', 503);
    }

    const operation = this.operation(kind, String(raw.requestId), fingerprint);
    const previous = doc.result;

    if (turn && review) {
      operation.autoReview = review;
    }

    if (answeredQuestion) {
      operation.answeredQuestion = answeredQuestion;
    }

    doc = await this.store.update(task, doc.id, (latest) => {
      Object.assign(latest, invalidateDecision(latest));
      latest.state = 'analyzing';

      if (!latest.operations.length) {
        latest.automatic = automatic;
      }

      latest.capabilities = capabilities;
      latest.operations.push(operation);

      if (!latest.messages.length) {
        addRunnerMessage(latest, 'node', context.sourceText);
        latest.messages.at(-1)!.sourceKind = context.targets
          .find((row) => row.node === context.identity.node)
          ?.executorKind;
      }

      if (humanText) {
        addRunnerMessage(latest, 'human', humanText, operation.id);
      }

      if (operation.autoReview && latest.operations.length > 1) {
        const notice = operation.autoReview === 'repair'
          ? 'Арбитр повторно проверяет остановку после ошибки формата ответа.'
          : operation.autoReview === 'diagnosis' ? 'Арбитр проверяет предложенную причину остановки.'
            : 'Включено автоматическое продолжение. Арбитр заново проверяет остановку перед решением.';

        addRunnerMessage(latest, 'system', notice, operation.id);
      }
    });

    const runDoc = { ...doc, result: previous };

    return this.launchRead(doc, operation, automatic, (controller, onExecution) => runArbiterConversation({
      store: this.store,
      doc: runDoc,
      context,
      operationId: operation.id,
      ...prepared,
      intent: kind,
      controller,
      timeoutMs: this.deps.turnTimeoutMs,
      readCurrent: () => this.deps.readContext(task),
      onExecution,
    }), turn);
  }

  /**
   * Остановка ждёт только чтение. Переход к записи получает блокировку задачи после
   * освобождения читающего job, иначе ручное продолжение ждало бы само себя.
   */
  private launchRead(
    doc: ArbiterConversation,
    operation: ArbiterOperation,
    automatic: boolean,
    run: (controller: AbortController, track: (execution: Promise<unknown>) => void) => Promise<void>,
    turn?: AutomaticTurn,
  ) {
    const { task } = doc.identity;
    const controller = new AbortController();

    if (this.closed) {
      controller.abort(new Error('Сервер завершает работу.'));
    }

    const doneLive = this.deps.live?.begin(task, {
      actor: automatic ? 'auto' : 'human',
      runId: operation.id,
    });
    const read = Promise.resolve().then(() => run(controller, (execution) => {
      const job = this.jobs.get(task);

      if (job?.operationId === operation.id) {
        job.execution = execution;
      }
    })).finally(() => {
      doneLive?.();
      this.jobs.delete(task);
    });

    this.track(task, operation, controller, read);

    const ack = this.ack(doc, operation);

    if (turn) {
      ack.completion = read.then(async () => {
        if (this.closed || controller.signal.aborted) {
          return;
        }

        await this.deps.automation!.withLock(task, async () => {
          const mutation = await this.admit(task, () => this.continueAutomatically(doc, operation, turn));

          await mutation?.completion;
        });
      });
      this.continuations.add(ack.completion);
      void ack.completion.finally(() => this.continuations.delete(ack.completion))
        .catch((error) => this.deps.onError?.(error));
    }

    return ack;
  }

  /**
   * Учитывается лишь результат последнего автоматического хода.
   * Флаг automatic в истории не даёт прав ни ручной реплике, ни восстановлению после сбоя.
   */
  private async continueAutomatically(
    doc: ArbiterConversation,
    operation: ArbiterOperation,
    turn: AutomaticTurn,
  ): Promise<ConversationAck | null> {
    const { task } = doc.identity;
    const port = this.deps.automation!;
    const current = await this.store.read(task, doc.id);
    const last = current?.operations.at(-1);

    if (this.closed || this.jobs.has(task) || current?.state !== 'awaiting_user'
      || last?.id !== operation.id || last.outcome !== 'completed') {
      return null;
    }

    const enabled = () => !this.closed && canonicalJson(port.settings()) === canonicalJson(turn.settings);
    const decline = async (message: string) => {
      await this.store.update(task, doc.id, (latest) => {
        addRunnerMessage(latest, 'system', message, operation.id);
      });

      return null;
    };
    const refusal = await port.verify(current.identity).catch((error: unknown) =>
      error instanceof ArbiterConversationError && error.code === 'not_arbitrable'
        ? error.message : 'Не удалось сверить текущую остановку. Решение не применено.');

    if (refusal || !enabled()) {
      return decline(refusal || 'Настройки арбитра изменились. Решение не применено.');
    }

    if (turn.gate) {
      const { decision, context } = turn.gate;

      if (decision && context.publication[decision.decision] && turn.settings.autoPublish !== true) {
        const fresh = await port.gate.read(task).catch(() => null);

        if (!sameStop(fresh?.identity, current.identity) || fresh?.basisHash !== context.basisHash
          || !enabled()) {
          return decline('Изменились ворота, документ или настройки. Проверьте результат вручную.');
        }

        await this.store.update(task, doc.id, (latest) => {
          const saved = latest.operations.at(-1)!;

          if (decision.decision === 'approved') {
            saved.publicationPending = true;
          }

          addRunnerMessage(latest, 'system',
            'После этого решения возможна публикация. Проверьте результат и примите решение вручную.',
            saved.id);
        });

        return null;
      }

      return this.launchGate(current, turn.gate, enabled);
    }

    const result = current.result;
    const choices = result?.proposals.filter((row) => row.recommended) || [];
    const proposal = choices[0];

    if (nextAutomaticReview(current) === 'diagnosis') {
      return null;
    }

    if (!result || result.questions.length || choices.length !== 1 || proposal?.kind !== 'apply') {
      return decline('Нет одного рекомендованного исправления без открытых вопросов. Выберите решение.');
    }

    const context = await this.deps.readContext(task);

    if (!context || !sameStop(context.identity, current.identity)) {
      return decline('Остановка изменилась. Решение не применено.');
    }

    const target = context.targets.find((row) => row.node === proposal.action.targetNode);

    if (!target?.resetNodes.includes(context.identity.node)) {
      return decline('Автоматический возврат не может пропустить этапы. Выберите решение.');
    }

    if (context.publicationTargets.includes(target.node) && turn.settings.autoPublish !== true) {
      return decline('Повтор может привести к публикации без следующих ворот. Подтвердите его вручную.');
    }

    if (context.limitedTargets.includes(target.node)) {
      if (context.recovery?.repeated && target.node === context.identity.node) {
        return decline('Повторная проверка уже прошла, но следующий этап снова вернул задачу. '
          + 'Нужно устранить причину отказа.');
      }

      return decline('Достигнут предел автоматических возвратов на этот этап. Выберите решение.');
    }

    const capabilities = await this.deps.capabilities(context);

    if (capabilities.status !== 'supported' || !enabled()) {
      return decline(capabilities.message || 'Настройки арбитра изменились. Решение не применено.');
    }

    const raw = { requestId: randomUUID(), proposalId: proposal.id };
    const fingerprint = createHash('sha256').update(canonicalJson(raw)).digest('hex');

    return this.launchApply(current, raw, fingerprint, capabilities, enabled);
  }

  /**
   * Сохраняет выбор на воротах до команды движку. Автор и основание берутся
   * из контекста сервера, ответ модели задаёт только вердикт и пояснение.
   */
  private async launchGate(
    doc: ArbiterConversation,
    gate: NonNullable<AutomaticTurn['gate']>,
    enabled: () => boolean,
  ) {
    if (!gate.decision) {
      return null;
    }

    const { decision, reason } = gate.decision;
    const operation = this.operation('gate', randomUUID(), gate.context.basisHash);

    operation.actor = ARBITER_ACTOR;
    operation.gate = { decision, basisHash: gate.context.basisHash };
    operation.reason = reason;
    operation.originalStage = {
      sequence: doc.identity.stageSequence,
      headEventHash: doc.identity.stageHeadHash,
    };

    doc = await this.store.update(doc.identity.task, doc.id, (latest) => {
      latest.state = 'applying';
      latest.operations.push(operation);
    });

    return this.mutation(doc, operation, () => this.deps.automation!.gate.apply(doc, operation, enabled));
  }

  /**
   * Исторический GET сохраняет read-only при изменении остановки.
   * Наблюдение принятого действия читает факты и не вызывает новую модель.
   */
  async snapshot(task: string, id: string, query: { afterSequence?: number; knownRevision?: number } = {}) {
    const doc = await this.store.read(task, id);

    if (!doc) {
      throw new ArbiterConversationError('not_found', 'Разбор не найден.', 404);
    }

    if (doc.state === 'analyzing' && !this.jobs.has(task) && !this.admissions.has(task)) {
      await this.interruptRead(doc, 'storage_failed',
        'Разбор прерван при сохранении. История доступна; повторите разбор явно.');
    }

    if (doc.identity.stop === 'gate') {
      if (doc.operations.some((row) => row.kind === 'gate' && row.outcome === 'unknown')) {
        await this.deps.automation?.gate.recover(doc);
      }
    } else {
      await this.deps.observe?.(doc);
    }

    const current = await this.deps.readContext(task).catch(() => null);
    const snapshot = await this.store.snapshot(task, id, query);

    return snapshot ? {
      ...snapshot, readOnly: !sameStop(current?.identity, doc.identity)
        || ['resolved', 'stale'].includes(snapshot.state)
    } : null;
  }

  wait(task: string) {
    return this.jobs.get(task)?.completion || Promise.resolve();
  }

  /**
   * Явная остановка адресует конкретный ход, чтобы запоздалая кнопка не прервала новый.
   * История завершается до ответа; применение решения этим действием не отменяется.
   */
  stopRead(task: string, operationId: string) {
    return this.admit(task, () => this.cancelRead(task, operationId,
      'Разбор остановлен человеком.'));
  }

  /**
   * Продолжение конвейера сначала прерывает читающий ход и сохраняет его историю.
   * Общая admission не допускает нового разбора между отменой и завершением запуска.
   */
  withReadStopped<T>(task: string, action: () => Promise<T>) {
    return this.admit(task, async () => {
      await this.cancelRead(task, undefined, 'Разбор остановлен перед продолжением прогона.');

      return action();
    });
  }

  /**
   * Отменяет только модельный разбор и ждёт освобождения job и живой отметки.
   * Отсутствие хода делает повтор остановки безопасным; чужой operationId закрывает отмену.
   */
  private async cancelRead(task: string, operationId: string | undefined, reason: string) {
    const job = this.jobs.get(task);

    if (!job) {
      return { ok: true, outcome: 'not_running' };
    }

    if (operationId && operationId !== job.operationId) {
      throw new ArbiterConversationError('stale_operation', 'Ход арбитра уже изменился.', 409);
    }

    if (job.kind === 'apply' || job.kind === 'resume' || job.kind === 'gate') {
      if (operationId) {
        throw new ArbiterConversationError('conversation_busy', 'Выполняется применение решения.', 409);
      }

      return { ok: true, outcome: 'not_running' };
    }

    job.controller.abort(new ArbiterConversationError('cancelled', reason));
    await job.completion;
    await job.execution?.catch(() => { });

    return { ok: true, outcome: 'stopped' };
  }

  /**
   * Закрытие процесса прерывает принадлежащие ему чтения, сохраняя историю.
   * Закрытие клиентского окна этот метод не вызывает.
   */
  async close() {
    this.closed = true;

    for (const job of this.jobs.values()) {
      job.controller.abort(new Error('Сервер завершает работу.'));
    }

    const active = [...this.jobs.values()].map((job) => job.completion);

    await Promise.allSettled([...this.continuations, ...active]);
  }

  /**
   * Вопрос и подпись выбранного ответа сохраняются вместе с ответом человека.
   * Старый id не может выбрать вариант из другого цикла решения.
   */
  private discussion(doc: ArbiterConversation, intent: Record<string, unknown>): {
    text: string;
    answeredQuestion?: ArbiterOperation['answeredQuestion'];
  } {
    if (typeof intent.text === 'string') {
      return { text: intent.text };
    }

    const question = doc.result?.questions.find((row) => row.id === intent.questionId);
    const answer = intent.customAnswer || question?.options.find((row) => row.id === intent.optionId)?.label;

    if (!question || typeof answer !== 'string') {
      throw new ArbiterConversationError('question_unknown', 'Вопрос или ответ уже недоступен.', 409);
    }

    return {
      text: `${question.text}\n\n${answer}`,
      answeredQuestion: {
        questionId: question.id,
        ...(typeof intent.optionId === 'string' ? { optionId: intent.optionId } : {}),
        question: question.text,
        answer,
      },
    };
  }

  private operation(
    kind: ArbiterOperation['kind'],
    requestId: string,
    fingerprint: string,
  ): ArbiterOperation {
    const now = new Date().toISOString();

    return {
      id: randomUUID(),
      requestId,
      fingerprint,
      kind,
      outcome: 'running',
      createdAt: now,
      updatedAt: now
    };
  }

  private ack(doc: ArbiterConversation, operation: ArbiterOperation): ConversationAck {
    return {
      conversationId: doc.id,
      operationId: operation.id,
      revision: doc.revision,
      operation,
      completion: this.wait(doc.identity.task)
    };
  }

  /**
   * Сохраняет владельца и вид операции для точной отмены читающего хода.
   * Ошибка фонового завершения передаётся общему обработчику сервиса.
   */
  private track(
    task: string,
    operation: ArbiterOperation,
    controller: AbortController,
    completion: Promise<void>,
  ) {
    this.jobs.set(task, {
      controller,
      completion,
      kind: operation.kind,
      operationId: operation.id,
    });
    void completion.catch((error) => this.deps.onError?.(error));
  }

  /**
   * Сериализует проверку и приём запросов одной задачи, не удерживая очередь весь ход модели.
   * Завершение прежней admission не снимает более новый хвост.
   */
  private admit<T>(task: string, action: () => Promise<T>) {
    const previous = this.admissions.get(task) || Promise.resolve();
    const next = previous.then(action, action);

    this.admissions.set(task, next);
    void next.finally(() => {
      if (this.admissions.get(task) === next) {
        this.admissions.delete(task);
      }
    }).catch(() => { });

    return next;
  }

  /**
   * Проверяет явный выбор и сохраняет окончательное указание до запуска движка.
   * Неизвестный предыдущий исход закрывает повторное применение даже с новым UUID.
   */
  private async launchApply(
    doc: ArbiterConversation,
    raw: Record<string, unknown>,
    fingerprint: string,
    capabilities: ArbiterCapabilities,
    automatic?: () => boolean,
  ): Promise<ConversationAck> {
    if (capabilities.status !== 'supported' || !this.deps.apply) {
      throw new ArbiterConversationError('runtime_unsupported', capabilities.message, 409);
    }

    if (doc.operations.some((row) => row.kind === 'apply'
      && ['unknown', 'accepted', 'resumed', 'resume_failed', 'running'].includes(row.outcome))) {
      throw new ArbiterConversationError(
        'apply_pending',
        'Предыдущее применение требует сверки, а не повтора.',
        409
      );
    }

    const proposalId = raw.originalProposalId || raw.proposalId;
    const proposal = doc.result?.proposals.find((row) => row.id === proposalId);

    if ((!raw.customAction || proposalId) && proposal?.kind !== 'apply') {
      throw new ArbiterConversationError('proposal_unknown', 'Предложение уже недоступно.', 409);
    }

    const action = decodeArbiterAction(
      raw.customAction
      || (proposal?.kind === 'apply' ? proposal.action : null),

      capabilities.targets,
      doc.identity.node
    );
    const operation = this.operation('apply', String(raw.requestId), fingerprint);

    if (automatic) {
      operation.actor = ARBITER_ACTOR;
    }

    operation.action = action;
    operation.reason = action.kind === 'retry_command'
      ? automatic ? 'Арбитр выбрал повтор проверки с теми же параметрами.'
        : 'По выбору человека: повторить прежнюю проверку с теми же параметрами.'
      : action.instruction;
    operation.originalStage = {
      sequence: doc.identity.stageSequence,
      headEventHash: doc.identity.stageHeadHash
    };

    if (proposal) {
      operation.originalProposal = proposal;
    }

    doc = await this.store.update(doc.identity.task, doc.id, (latest) => {
      Object.assign(latest, invalidateDecision(latest));
      latest.capabilities = capabilities;
      latest.state = 'applying';
      latest.operations.push(operation);
      addRunnerMessage(latest, automatic ? 'arbiter' : 'human', operation.reason!, operation.id);
    });

    return this.mutation(doc, operation,
      (controller) => this.deps.apply!(doc, operation, controller, automatic), automatic);
  }

  /**
   * Повтор запуска имеет собственную операцию, связанную с уже принятым решением.
   * Источник stop здесь не проверяется: его уже заменил готовый к запуску target.
   */
  private async launchResume(
    doc: ArbiterConversation,
    raw: Record<string, unknown>,
    fingerprint: string,
  ): Promise<ConversationAck> {
    await this.deps.validateResume?.(doc, raw);

    const operation = this.operation('resume', String(raw.requestId), fingerprint);

    operation.applyOperationId = arbiterText(raw.applyOperationId, 500);
    operation.acceptedEvent = decodeStageIdentity(raw.acceptedEvent);
    operation.expectedCurrentStage = decodeStageIdentity(raw.expectedCurrentStage);

    doc = await this.store.update(doc.identity.task, doc.id, (latest) => {
      latest.operations.push(operation);
    });

    return this.mutation(doc, operation, () => this.deps.resume!(doc, operation, raw));
  }

  /**
   * Мутация принадлежит сервису после durable ack и завершается сохранённым исходом.
   * Ошибка запуска не оживляет кнопку применения уже принятого решения.
   */
  private mutation(
    doc: ArbiterConversation,
    operation: ArbiterOperation,
    action: (controller: AbortController) => Promise<void>,
    enabled?: () => boolean,
  ) {
    const task = doc.identity.task;
    const controller = new AbortController();
    let invoked = false;
    const completion = Promise.resolve().then(() => {
      if (this.closed || controller.signal.aborted) {
        throw new ArbiterConversationError('server_restarting', 'Сервер завершает работу.', 503);
      }

      if (enabled && !enabled()) {
        throw new ArbiterConversationError('automation_disabled', 'Настройки арбитра изменились.', 409);
      }

      invoked = true;

      return action(controller);
    }).catch(async (error: unknown) => {
      await this.store.update(task, doc.id, (latest) => {
        const saved = latest.operations.find((row) => row.id === operation.id)!;

        if (saved.outcome === 'running') {
          const decision = operation.kind === 'apply' || operation.kind === 'gate';

          saved.outcome = decision && invoked ? 'unknown' : 'failed';
          saved.error = error instanceof ArbiterConversationError ? error.code : 'operation_failed';

          if (decision && !invoked) {
            latest.state = 'interrupted';
          }

          addRunnerMessage(
            latest,
            'system',
            'Не удалось подтвердить действие. Обновите состояние перед повтором.'
          );
        }
      });
    }).finally(() => this.jobs.delete(task));

    this.track(task, operation, controller, completion);

    return this.ack(doc, operation);
  }
}
