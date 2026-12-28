// Один WebSocket на подписку DSH. Отдельные follow и $events позволяют держать
// ответы агента и спросы человека открытыми до завершения исходного хода.
import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';

import { markStreamFailure } from '../chat/streamDiagnostics.ts';
import type { StreamDiagnostics } from '../chat/streamDiagnostics.ts';
import type { DeepSeekWebClient } from './serverClient.ts';

export interface DeepSeekWireFrame {
  type: string;
  [key: string]: unknown;
}

/**
 * По одной подписке на сокет. Pong отправляет ws, наблюдение за Ping нужно
 * только для диагностики непредвиденного закрытия без записи содержимого кадров.
 */
export function openDeepSeekStream({
  client,
  endpoint,
  stream = endpoint === '$events' ? 'events' : 'session',
  args,
  onItem,
  onClose,
}: {
  client: DeepSeekWebClient;
  endpoint: string;
  stream?: StreamDiagnostics['stream'];
  args: Record<string, unknown>;
  onItem: (item: DeepSeekWireFrame) => void;
  onClose: (error: Error) => void;
}) {
  const streamId = randomUUID();
  const wsUrl = new URL('/api/remote.mux', client.baseUrl);
  wsUrl.protocol = 'ws:';
  const socket = new WebSocket(wsUrl, { headers: { Cookie: client.cookie } });
  let closed = false;
  let pingReference = 0;
  let maxPingGapMs: number | undefined;
  let settled = false;
  let resolveReady!: () => void;
  let rejectReady!: (error: Error) => void;
  const ready = new Promise<void>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  // После error сокет ещё пришлёт close. Сохраняем первичную причину ровно один раз.
  // При штатном закрытии до первого кадра нужно лишь разблокировать ожидающего ready.
  const fail = (error: Error, streamFailure: StreamDiagnostics['streamFailure'], wsCloseCode?: number) => {
    if (!settled) {
      settled = true;
      rejectReady(error);
    }

    if (closed) {
      return;
    }

    closed = true;
    markStreamFailure(error, {
      stream,
      streamFailure,
      ...(wsCloseCode !== undefined ? { wsCloseCode } : {}),
      ...(maxPingGapMs !== undefined ? {
        lastPingAgoMs: Math.round(performance.now() - pingReference),
        maxPingGapMs,
      } : {}),
    });
    onClose(error);
  };

  socket.on('open', () => {
    pingReference = performance.now();
    socket.send(JSON.stringify({ type: 'open', streamId, endpoint, payload: { args } }));
  });
  // После паузы несколько Ping могут прийти подряд прямо перед close.
  // Считаем и первый интервал от открытия, чтобы не потерять такую паузу в коротком ходе.
  socket.on('ping', () => {
    const now = performance.now();

    maxPingGapMs = Math.max(maxPingGapMs ?? 0, Math.round(now - pingReference));
    pingReference = now;
  });
  socket.on('message', (raw) => {
    if (closed) {
      return;
    }

    let frame: { type?: unknown; streamId?: unknown; value?: unknown; error?: { message?: string } } | null;

    try {
      frame = JSON.parse(String(raw));
    } catch {
      frame = null;
    }

    if (!frame || typeof frame !== 'object' || Array.isArray(frame)) {
      fail(new Error('DeepSeek web прислал неверный кадр'), 'invalid_frame');
      socket.close();

      return;
    }

    if (frame.streamId !== streamId) {
      return;
    }

    if (frame.type === 'error') {
      const message = String(frame.error?.message || 'DeepSeek web закрыл поток с ошибкой');

      fail(new Error(message), 'stream_error');
      socket.close();

      return;
    }

    if (frame.type === 'end') {
      fail(new Error('DeepSeek web закрыл поток до завершения хода'), 'stream_end');

      return;
    }

    if (frame.type !== 'item' || !frame.value || typeof frame.value !== 'object') {
      return;
    }

    if (!settled) {
      settled = true;
      resolveReady();
    }

    onItem(frame.value as DeepSeekWireFrame);
  });
  socket.on('error', (error) => fail(error, 'ws_error'));
  socket.on('close', (code) => fail(new Error('WebSocket DeepSeek закрылся'), 'ws_close', code));

  return {
    ready,
    close() {
      closed = true;
      socket.close();
    },
  };
}
