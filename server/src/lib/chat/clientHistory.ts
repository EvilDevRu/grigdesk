import { createReadStream, promises as fs } from 'node:fs';
import { Readable } from 'node:stream';

import type { FastifyReply } from 'fastify';
import type { HistoryPage } from './storage/contract.ts';

/**
 * Файл содержит только массив сообщений. Метаданные той же версии
 * и поля маршрута добавляются до начала передачи, без отдельной транзакции.
 */
export function sendHistory(reply: FastifyReply, page: HistoryPage, fields: Record<string, unknown> = {}) {
  const { chat, spool, window } = page;
  const data = { ...fields, ...(window ? { window } : {}) };

  if (!spool) {
    return { ...data, chat };
  }

  const prefix = Buffer.from(JSON.stringify({ ...data, chat }).slice(0, -2) + ',"messages":');
  const suffix = Buffer.from('}}');
  const file = createReadStream(spool.file);

  file.on('close', () => {
    void fs.unlink(spool.file).catch(() => {
      // При аварийном завершении работаем с остатками на следующем старте.
    });
  });

  async function* body() {
    try {
      yield prefix;
      yield* file;
      yield suffix;
    } finally {
      file.destroy();
    }
  }

  const stream = Readable.from(body(), { objectMode: false });

  // open может завершиться ошибкой ещё до запроса первого байта от HTTP.
  // В этот момент итератор body пока не подписался на события самого файла.
  file.once('error', (error) => stream.destroy(error));
  reply.raw.once('close', () => stream.destroy());
  stream.once('close', () => file.destroy());

  if (reply.raw.destroyed) {
    stream.destroy();

    return reply;
  }

  return reply.type('application/json; charset=utf-8')
    .header('content-length', prefix.length + spool.size + suffix.length)
    .send(stream);
}
