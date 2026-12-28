import { runFixture } from './rich-turn-0.149.0.mjs';

interface TurnContext {
  send: (event: unknown) => void;
  activeTurn: { id: string };
  threadId: string;
}

interface Stream {
  chunks: string[];
  completed?: Record<string, unknown> | Record<string, unknown>[];
  summary?: Record<string, unknown>;
}

// В CLI 0.178.0 успешный turn/completed может нести summary с итоговым
// agentMessage. Дельты, завершение реплики и снимок задаём независимо.
const { chunks, completed, summary }: Stream = JSON.parse(process.env.GRIGDESK_CODEX_REPLY || '{}');

runFixture({
  /**
   * Используем адресацию настоящего хода фикстуры. Несколько завершений
   * имитируют повторную доставку одного блока до общего финала.
   */
  onTurn({ send, activeTurn, threadId }: TurnContext) {
    const scope = { threadId, turnId: activeTurn.id };
    const message = {
      type: 'agentMessage',
      id: 'answer-stream',
      phase: 'final_answer',
      delivery: null,
      moderation: null,
      text: '',
    };

    send({ method: 'item/started', params: { ...scope, item: message } });

    for (const delta of chunks) {
      send({
        method: 'item/agentMessage/delta',
        params: {
          ...scope,
          itemId: message.id,
          delta,
        },
      });
    }

    const completions = Array.isArray(completed) ? completed : [completed];

    for (const completion of completions) {
      if (!completion) {
        continue;
      }

      send({
        method: 'item/completed',
        params: { ...scope, item: { ...message, ...completion } },
      });
    }

    const turn = {
      ...activeTurn,
      itemsView: summary ? 'summary' : 'notLoaded',
      items: summary ? [{ ...message, ...summary }] : [],
      status: 'completed',
    };

    send({ method: 'turn/completed', params: { threadId, turn } });
  },
});
