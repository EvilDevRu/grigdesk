import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

import { testWithDeepSeekBinary as test } from '../helpers/deepseekIntegration.mts';
import { ensureTestDeepSeekBinary } from '../helpers/deepseekBinary.mts';
import { glmBinaryFixture } from '../helpers/glmBinary.mts';
import { glmRequestMessages } from '../helpers/glmLoopback.mts';
import { glmTextReply, glmToolCall } from '../helpers/glmProductionFixture.mts';
import { recordOrEmpty } from '../../shared/lib/objects.ts';
import chatModule from '../../server/src/modules/chat/index.ts';
import type { GrigDeskConfig } from '../../server/src/config.ts';
import type { ExecutorAdapter } from '../../server/src/lib/executors/index.ts';

const requireServer = createRequire(new URL('../../server/package.json', import.meta.url));
const Fastify = requireServer('fastify') as typeof import('fastify').default;
const prompt = 'Выполни синтетическую проверку по расписанию';

/**
 * Нативное правило DSH использует UTC и точность до секунды.
 * Срок начинается с первого модельного запроса, независимо от запуска ELF.
 */
function scheduleAt(delayMs: number, target = 'this_session') {
  const at = new Date(Date.now() + delayMs).toISOString().replace(/[-:]|\.\d{3}/gu, '');

  return {
    target,
    title: 'Проверка таймера',
    prompt,
    rrule: `DTSTART:${at}\nRRULE:FREQ=DAILY;COUNT=1`,
  };
}

function tool(payload: unknown, name: string): Record<string, unknown> | undefined {
  const { tools } = recordOrEmpty(payload);

  return Array.isArray(tools) ? tools.map((entry) => recordOrEmpty(recordOrEmpty(entry).function))
    .find((entry) => entry.name === name) : undefined;
}

/**
 * Распознаёт новое поручение по штатному обрамлению Harness.
 * Обычная запись времени после пользовательского сообщения не меняет источник.
 */
function hasReminder(payload: Record<string, unknown>): boolean {
  return glmRequestMessages(payload).some((entry) => {
    const text = JSON.stringify(entry.content);

    return entry.role === 'user' && text.includes('[SCHEDULE REMINDER]') && text.includes(prompt);
  });
}

test('ELF и HTTP: расписание чата восстанавливает доставку и сверяет актуальный доступ', {
  timeout: 180_000,
}, async (t) => {
  const candidate = await ensureTestDeepSeekBinary();
  let allow = true;
  let effects = 0;
  let schemaTargets: unknown;
  let forbiddenResult: unknown;
  let allowedResult: unknown;
  let disabledSchema: unknown;
  const fixture = await glmBinaryFixture(t, {
    pair: { a: candidate, b: candidate },
    respond: (payload, index) => {
      if (index === 0) {
        const create = tool(payload, 'schedule_create');

        const { target } = recordOrEmpty(recordOrEmpty(create?.parameters).properties);

        schemaTargets = recordOrEmpty(target).enum;

        return glmToolCall('schedule_create', scheduleAt(6000, 'new_once'), 'wrong-target');
      }
      if (index === 1) {
        forbiddenResult = glmRequestMessages(payload).findLast((entry) => entry.role === 'tool');

        return glmToolCall('schedule_create', scheduleAt(6000), 'chat-schedule');
      }
      if (index === 2) {
        allowedResult = glmRequestMessages(payload).findLast((entry) => entry.role === 'tool');

        return glmTextReply('Поручение поставлено');
      }
      if (hasReminder(payload)) {
        effects += 1;

        return glmTextReply('Доставка по расписанию');
      }

      disabledSchema = tool(payload, 'schedule_create');

      return glmTextReply('Схемы расписания выключены');
    },
  });

  const config = {
    ...fixture.config,
    chatsDir: path.join(fixture.root, 'chats'),
    chatStoreLegacyPath: path.join(fixture.root, 'legacy.json'),
    chatBindingsDir: path.join(fixture.root, 'bindings'),
    factoryHome: fixture.root,
    port: 18144,
  };

  /**
   * Несколько серверов по очереди работают с одним хранилищем чатов.
   * Каждый использует production-модуль и реальный двоичный адаптер GLM.
   */
  async function startChat() {
    const app = Fastify({ logger: false });

    app.decorate('sse', { broadcast() {} });
    await app.register(chatModule, {
      config: config as GrigDeskConfig,
      factoryState: {
        readEnv: async () => ({}),
        async readRegistry() {
          throw new Error('Тестовый разговор не привязан к реестру конвейера.');
        },
        async readTrustedAttempt() {
          throw new Error('Тестовый разговор не привязан к попытке конвейера.');
        },
        verifyTrustedEnvironment: () => false,
      },
      prefs: { read: () => ({ providerSettings: { glm: { allowSchedule: allow } } }) },
      internalToken: 'local-fixture',
      modelsRegistry: async () => ({ glm: [{ id: fixture.model, efforts: ['low', 'high', 'max'] }] }),
      // Реестр приводит адаптер с конкретной конфигурацией к общему ABI исполнителей.
      executorResolver: async (provider) => (
        provider === 'glm' ? fixture.adapter as unknown as ExecutorAdapter : null
      ),
    });
    await app.ready();

    return app;
  }

  let app = await startChat();
  const modelRef = {
    provider: 'glm',
    model: fixture.model,
  };

  /**
   * Адресный запрос возвращает сохранённые ответы и после перезапуска сервера.
   * У фонового запуска есть runId, но нет идентификатора клиентской отправки.
   */
  async function deliveries() {
    const response = await app.inject('/api/chat/store/chat/schedule-chat?window=1');

    assert.equal(response.statusCode, 200, response.body);

    const messages: Record<string, unknown>[] = response.json().chat.messages;

    return messages.filter((row) => row.role === 'assistant' && row.serverCanonical === true
      && !row.turnId && row.kind !== 'assistant-block');
  }

  t.after(async () => app.close());

  for (const id of ['schedule-chat', 'other-chat']) {
    const stored = await app.inject({
      method: 'PATCH',
      url: `/api/chat/store/chat/${id}`,
      payload: {
        patch: {
          modelRef,
          mode: 'auto',
          workdir: { kind: 'path', path: fixture.cwd },
        },
      },
    });

    assert.equal(stored.statusCode, 200, stored.body);
  }

  const response = await app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: {
      chatKey: 'schedule-chat',
      modelRef,
      mode: 'auto',
      message: 'Запланируй синтетическое поручение',
    },
  });

  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.json().reply, 'Поручение поставлено', response.body);
  assert.deepEqual(schemaTargets, ['this_session']);
  assert.ok(forbiddenResult);
  assert.doesNotMatch(JSON.stringify(forbiddenResult), /"scheduledAt"/u);
  assert.match(JSON.stringify(allowedResult), /scheduledAt/u);
  await app.close();

  allow = false;
  app = await startChat();
  await pause(7000);
  assert.equal(fixture.mock.requests.length, 3);
  assert.deepEqual(await deliveries(), []);

  const disabled = await app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: {
      chatKey: 'other-chat',
      modelRef,
      mode: 'auto',
      message: 'Проверь схему без настройки',
    },
  });

  assert.equal(disabled.json().reply, 'Схемы расписания выключены', disabled.body);
  assert.equal(disabledSchema, undefined);
  await app.close();

  allow = true;
  app = await startChat();

  const signal = AbortSignal.timeout(25_000);
  let delivered = await deliveries();

  while (!delivered.length) {
    await pause(200, undefined, { signal });
    delivered = await deliveries();
  }

  assert.equal(delivered.length, 1);
  assert.equal(delivered[0]?.text, 'Доставка по расписанию');
  assert.ok(delivered[0]?.runId);
  assert.equal(effects, 1);

  await app.close();
  app = await startChat();
  await pause(1500);
  assert.equal(effects, 1);
  assert.deepEqual(await deliveries(), delivered);
});

for (const scenario of ['без выдачи', 'с выдачей', 'стоп'] as const) {
  test(`ELF: расписание принадлежит узлу конвейера (${scenario})`, {
    timeout: 180_000,
  }, async (t) => {
    const candidate = await ensureTestDeepSeekBinary();
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(40_000)]);
    const granted = scenario !== 'без выдачи';
    const fixture = await glmBinaryFixture(t, {
      pair: { a: candidate, b: candidate },
      respond: (payload, index) => {
        if (index === 0) {
          assert.equal(Boolean(tool(payload, 'schedule_create')), granted);

          return glmToolCall('schedule_create', scheduleAt(3500), 'stage-schedule');
        }
        if (index === 1) {
          if (scenario === 'стоп') {
            setTimeout(() => controller.abort(), 400).unref();
          }

          return glmTextReply('До доставки');
        }

        assert.ok(hasReminder(payload));

        return index === 2
          ? glmToolCall('write', { file_path: 'scheduled.txt', content: 'один раз' }, 'stage-effect')
          : glmTextReply('Итог расписания этапа');
      },
    });
    const task = '17';
    const stage = 'IMPLEMENT';
    const runId = 'schedule-test';
    const epoch = '1';
    const turn = fixture.run({
      factory: true,
      signal,
      factoryContext: {
        task,
        stage,
        runId,
        epoch,
        filesystem: 'state-only',
        stateDir: fixture.cwd,
        nativeTools: true,
        ...(granted ? { schedule: true as const } : {}),
        statusServer: {
          name: 'factory-status',
          command: process.execPath,
          args: [
            new URL('../fixtures/deepseek-harness/toolPermissionMcp.mjs', import.meta.url).pathname,
            path.join(fixture.root, 'factory-status'),
            'stage_progress',
          ],
          env: Object.entries({
            FACTORY_RUN_TASK: task,
            FACTORY_RUN_STAGE: stage,
            FACTORY_RUN_ID: runId,
            FACTORY_RUN_EPOCH: epoch,
            FACTORY_STATUS_MODE: 'request',
            FACTORY_STATUS_REQUEST_DIR: fixture.root,
          }).map(([name, value]) => ({ name, value })),
        },
      },
    });
    const marker = path.join(fixture.cwd, 'scheduled.txt');

    if (scenario === 'стоп') {
      await assert.rejects(turn, { stopped: true });
      await pause(4000);
      assert.equal(fixture.mock.requests.length, 2);
      await assert.rejects(fs.stat(marker), { code: 'ENOENT' });

      return;
    }

    const result = await turn;
    const outcome = result.steps.find((step) => step.k === 'res' && step.id === 'stage-schedule');

    assert.equal(outcome?.ok, granted, JSON.stringify(result.steps));
    assert.equal(result.reply, granted ? 'Итог расписания этапа' : 'До доставки');
    assert.equal(fixture.mock.requests.length, granted ? 4 : 2);

    if (granted) {
      assert.equal(await fs.readFile(marker, 'utf8'), 'один раз');
    }
  });
}
