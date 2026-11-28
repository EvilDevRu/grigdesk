import { setTimeout as wait } from 'node:timers/promises';

import { recordOrEmpty } from '../../../../shared/lib/objects.ts';

import type { DeepSeekWebClient } from '../deepseek/serverClient.ts';
import { glmAccessError } from './env.ts';

const MAX_TIMER_MS = 2_147_483_647;

/**
 * Запрашивает состояние только открытой сессии. В режиме dispatch DSH сохраняет
 * наступление срока до того, как передаст поручение агенту.
 */
export async function pollGlmSchedule(
  client: DeepSeekWebClient, sessionId: string, dispatch: boolean, signal?: AbortSignal,
): Promise<{ nextAt: number | null; dispatched: boolean }> {
  const { nextAt, dispatched } = recordOrEmpty(await client.rpc(
    'schedule/grigdeskPoll', { request: { sessionId, dispatch } }, 10_000, signal,
  ));

  if (!(nextAt === null || typeof nextAt === 'number' && Number.isSafeInteger(nextAt) && nextAt > 0)
    || typeof dispatched !== 'boolean' || dispatched && (!dispatch || nextAt !== null)) {
    throw glmAccessError('glm_schedule_protocol_invalid', 'Harness не подтвердил состояние расписания GLM.');
  }

  return { nextAt, dispatched };
}

/**
 * Узел держит таймер только внутри собственного запуска и бюджета времени.
 * После ожидания DSH заново проверяет наступление срока и готовность агента.
 */
export async function waitForGlmStageSchedule(
  client: DeepSeekWebClient, sessionId: string, signal?: AbortSignal,
): Promise<boolean> {
  while (!signal?.aborted) {
    const { nextAt, dispatched } = await pollGlmSchedule(client, sessionId, true, signal);

    if (dispatched || nextAt === null) {
      return dispatched;
    }

    await wait(Math.min(MAX_TIMER_MS, Math.max(250, nextAt - Date.now())), undefined, { signal });
  }

  signal.throwIfAborted();

  return false;
}
