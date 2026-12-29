import type { StoredChat } from './historyStore.ts';
import type { ResolvedWorkdir } from './workdir.ts';

export interface TurnWorkspace {
  workspace: ResolvedWorkdir;
  previousRunId: string;
  consumeSeed?: boolean;
  summarySeed?: string;
}

export const EMPTY_WORKDIR_MEMORY = {
  sessionId: null,
  executionRunId: null,
  pendingSeed: '',
  contextTokens: 0,
  contextWindow: 0,
  contextMetric: '',
  contextIsEstimate: false,
  totalInputTokens: 0,
  cachedInputTokens: 0,
  contextCache: null,
  compactedAt: 0,
};

/**
 * Выжимка переходит из зарезервированной в использованную только
 * вместе с ответом. При отказе записи в БД остаётся и текст, и seedClaim.
 * Самостоятельный сброс сессии при неудаче остаётся за владельцем привязки.
 */
export function finishWorkspace(chat: StoredChat, turnId: string, runId: string, update: TurnWorkspace) {
  const { workspace, consumeSeed, summarySeed } = update;
  const state = chat.workdirState;
  const claim = state?.seedClaim;
  const consumed = consumeSeed && claim && (!turnId || claim.id === turnId);

  chat.workdirState = {
    ...state,
    committed: workspace,
    sessionWorkspace: workspace,
    ...(consumed ? { seed: '', seedClaim: null } : {}),
  };

  if (summarySeed !== undefined) {
    Object.assign(chat, EMPTY_WORKDIR_MEMORY, { pendingSeed: summarySeed });
  } else {
    chat.executionRunId = runId;

    if (consumeSeed) {
      chat.pendingSeed = '';
    }
  }
}
