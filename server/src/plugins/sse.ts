// Плагин SSE — push-обновления окну вместо polling'а.
// `fs.watch` на единственном каталоге состояния → рассылка события
// `state-change` всем клиентам. Эндпоинт: GET /api/events (text/event-stream).
// Наружу: `sse.broadcast(name, payload)`, `sse.subscribe(listener)` и `sse.clientCount()` —
// сколько окон держат поток прямо сейчас.
import fp from 'fastify-plugin';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { ServerResponse } from 'node:http';

export interface SsePluginOptions {
  stateDir: string;
  // Период сердцебиения; окно телефона считает мёртвым поток, молчащий дольше двух периодов.
  // Тесты сокращают его, сборка использует 25 секунд.
  heartbeatMs?: number;
}

type SseListener = (event: string, data?: unknown) => void;

// Один bootId на процесс; переподключение той же вкладки его не меняет.
const bootId = randomUUID();

/**
 * Один поток на вкладку: hello при открытии, рассылка именованных событий и сердцебиение.
 * Каталог состояния наблюдается один раз на процесс; ошибка слушателя не рвёт рассылку.
 */
async function ssePlugin(fastify: FastifyInstance, opts: SsePluginOptions): Promise<void> {
  const stateDir = opts.stateDir;
  const heartbeatMs = opts.heartbeatMs ?? 25000;
  const clients = new Set<ServerResponse>();
  // In-process слушатели тех же событий, что уезжают окнам: телеграм-пульт получает
  // state-change/chat-* без второго watcher-а. Ошибка слушателя не рвёт рассылку.
  const listeners = new Set<SseListener>();

  /** Одно событие всем: и открытым вкладкам, и внутренним слушателям процесса. */
  function broadcast(event: string, data?: unknown): void {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of clients) {
      try { res.write(payload); } catch { /* мёртвый клиент уберётся на close */ }
    }
    for (const listener of listeners) {
      try { listener(event, data); } catch { /* слушатель сам отвечает за себя */ }
    }
  }
  function subscribe(listener: SseListener): () => void {
    listeners.add(listener);

    return () => {
      listeners.delete(listener);
    };
  }
  // Сколько окон держат поток. Слушатели процесса (пульт) не в счёте: они подписаны
  // всегда, и фоновой работе по ним не отличить «никто не смотрит» от «смотрят все».
  function clientCount(): number {
    return clients.size;
  }

  fastify.decorate('sse', { broadcast, subscribe, clientCount });

  // Файловые изменения приходят пачками, шлём не чаще
  // раза в 300 мс. Событие безадресное («что-то изменилось»), поэтому склейка законна.
  let timer: NodeJS.Timeout | null = null;
  let watcher: fs.FSWatcher | null = null;
  const onChange = () => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      broadcast('state-change', { at: Date.now() });
    }, 300);
  };
  // Каталога может ещё не быть — сервер остаётся доступен, но пишет явное предупреждение.
  try {
    watcher = fs.watch(stateDir, onChange);
  } catch (err) {
    const reason = String((err as { message?: unknown } | null)?.message || err);

    fastify.log.warn(`fs.watch на ${stateDir} не запущен: ${reason}`);
  }

  fastify.get('/api/events', (request, reply) => {
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(`event: hello\ndata: ${JSON.stringify({ at: Date.now(), bootId })}\n\n`);
    clients.add(res);

    // Сердцебиение не даёт прокси оборвать соединение и, в отличие от комментария `: ping`,
    // доходит до окна как именованное событие: EventSource комментарии скрывает, и окно
    // телефона после фона не могло отличить живой поток от молчащего мёртвого.
    // Рассылка идёт только этому клиенту: внутренним слушателям служебный сигнал не нужен.
    const ping = setInterval(() => {
      try {
        res.write(`event: heartbeat\ndata: ${JSON.stringify({ at: Date.now() })}\n\n`);
      } catch {
        /* закроется */
      }
    }, heartbeatMs);

    request.raw.on('close', () => {
      clearInterval(ping);
      clients.delete(res);
    });
  });

  fastify.addHook('onClose', async () => {
    if (timer) clearTimeout(timer);
    watcher?.close();
    for (const res of clients) {
      try {
        res.end();
      } catch {
        /* уже закрыт */
      }
    }
    clients.clear();
  });
}

export default fp(ssePlugin, { name: 'grigdesk-sse' });
