import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { browserUrl } from '../../../../shared/browser/browserContract.ts';
import { parseServerTabCommand } from '../../../../shared/browser/serverBrowserContracts.ts';
import type { ServerBrowserStatus } from '../../../../shared/browser/serverBrowserContracts.ts';
import { isPlainRecord } from '../../../../shared/lib/objects.ts';
import { browserErrorCode } from '../../lib/browser/browserResult.ts';
import type { BrowserService } from '../../lib/browser/browserService.ts';

/**
 * Панель браузера доступна только пользовательской сессии.
 * Общий auth guard остаётся обязательным, а request body не выбирает способ авторизации.
 */
function human(request: FastifyRequest): void {
  if (request.authKind !== 'session') {
    throw new Error('browser_human_required');
  }
}

/**
 * Ручная проверка сохраняет неизвестные поля до отказа вместо AJV removeAdditional.
 * Поля проверяются до обращения к рабочей вкладке.
 */
function body(request: FastifyRequest, allowed: string[]): Record<string, unknown> {
  if (!isPlainRecord(request.body) || Object.keys(request.body).some((key) => !allowed.includes(key))) {
    throw new Error('browser_request_invalid');
  }

  return request.body;
}

/**
 * Ошибка отдаёт стабильный код без private paths, stack и текста страницы.
 * Неизвестный отказ скрывается за общей ошибкой недоступности браузера.
 */
function refuse(reply: FastifyReply, error: unknown) {
  const message = error instanceof Error ? error.message : '';
  const code = message === 'browser_frame_stale' || message === 'browser_human_required'
    ? message : browserErrorCode(error);
  const conflicts = [
    'browser_frame_stale', 'browser_tab_busy', 'browser_tab_missing',
  ];
  const status = code === 'browser_human_required' ? 403 : conflicts.includes(code) ? 409
    : code === 'browser_request_invalid' ? 400 : 503;

  return reply.code(status).send({ error: code });
}

/**
 * Чтение кадров и ввод доступны только общей пользовательской сессии.
 * Вызов агента по CLI или внутреннему токену не подменяет человека.
 */
export default async function browserModule(app: FastifyInstance, { workspace, owners }: BrowserService) {
  function handle(run: (request: FastifyRequest) => Promise<unknown>) {
    return async (request: FastifyRequest, reply: FastifyReply) => {
      reply.header('Cache-Control', 'no-store');

      try {
        human(request);

        return await run(request);
      } catch (error) {
        return refuse(reply, error);
      }
    };
  }

  const limits = { bodyLimit: 65536 };

  app.get('/api/browser/server', handle(async (): Promise<ServerBrowserStatus> => ({
    tabs: await workspace.list(),
  })));
  app.post('/api/browser/server/prepare', limits, handle(async (request) => {
    const { chatId, url } = body(request, ['chatId', 'url']);

    if (typeof chatId !== 'string' || !/^[a-zA-Z0-9_-]{1,160}$/u.test(chatId)) {
      throw new Error('browser_request_invalid');
    }

    let address: string;

    try {
      address = browserUrl(url);
    } catch {
      throw new Error('browser_request_invalid');
    }

    return workspace.prepare(await owners.chat(chatId), address);
  }));
  app.post('/api/browser/server/tab', limits, handle((request) => {
    return workspace.control(parseServerTabCommand(request.body));
  }));
}
