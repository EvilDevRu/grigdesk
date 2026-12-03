import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';

import { isRecord, recordOrNull } from '../../../../shared/lib/objects.ts';

import { qwenModelProvider } from './modelProvider.ts';
import type { QwenSnapshot } from './settings.ts';

const AUTH_HEADERS = new Map([
  ['bearer', 'authorization'],
  ['api-key', 'x-api-key'],
  ['google-api-key', 'x-goog-api-key'],
]);
const API_PATHS = new Map([
  ['openai', /^\/chat\/completions$/u],
  ['anthropic', /^\/(?:v1\/)?messages$/u],
  ['gemini', /^\/(?:v1beta\/)?models\/[a-z\d._-]+:(?:streamGenerateContent|generateContent)$/iu],
]);
const REQUEST_MAX_BYTES = 48 * 1024 * 1024;
const DELEGATION_TOOLS = new Set([
  'workflow', 'subagent', 'subagent_fork', 'list_subagent_models', 'list_agents', 'wait_agent',
  'send_message', 'interrupt_agent',
]);

type Provider = NonNullable<ReturnType<typeof qwenModelProvider>> & {
  credential: string;
  models: Set<string>;
};

type Target = {
  url: URL;
  headers: Headers;
  models: Set<string>;
  protocol: string;
  api: string;
};

type TargetCheck = { target: Target } | { refusal: string };

export interface QwenGatewayLog {
  warn?: (fields: Record<string, unknown>, message: string) => void;
}

/**
 * Код сетевой ошибки читается из cause: Node кладёт туда ECONNREFUSED, ENOTFOUND
 * и сертификатные причины, а сообщение может содержать адрес и заголовки запроса.
 */
function errorCode(error: unknown): string {
  const code = (error as { cause?: { code?: unknown } } | null)?.cause?.code;

  return typeof code === 'string' ? code : (error as Error | null)?.name || 'Error';
}

/**
 * OpenAI, Anthropic и Gemini помещают имена MCP в разные поля объявлений.
 * Запрос без объявлений инструментов — служебный (сжатие памяти, заголовок) и не
 * решает допуск рабочего MCP: вызвать инструменты он не может, поэтому остаётся
 * нейтральным, а защёлку решает первый запрос, где инструменты действительно есть.
 */
function advertisesWorkMcp(payload: unknown): boolean | null {
  const tools = recordOrNull(payload)?.tools;

  if (!Array.isArray(tools)) {
    return null;
  }

  const hasWorkPrefix = (value: unknown) => typeof value === 'string'
    && value.startsWith('mcp__grigdesk-work__');

  return tools.map(recordOrNull).some((tool) => hasWorkPrefix(tool?.name)
    || hasWorkPrefix(recordOrNull(tool?.function)?.name)
    || (Array.isArray(tool?.functionDeclarations) && tool.functionDeclarations.map(recordOrNull)
      .some((declaration) => hasWorkPrefix(declaration?.name))));
}

/**
 * Старые профили Harness могут рекламировать вложенные инструменты без обработчика.
 * В каждом API сохраняем обычные инструменты и публикуем только готовый workflow.
 */
function filterDelegationTools(payload: unknown, workflow: boolean): boolean {
  if (!isRecord(payload) || !Array.isArray(payload.tools)) {
    return false;
  }

  const allowed = (name: unknown) => typeof name !== 'string' || !DELEGATION_TOOLS.has(name)
    || (workflow && name === 'workflow');
  const tools = [];
  let changed = false;

  for (const item of payload.tools) {
    const tool = recordOrNull(item);

    if (!allowed(tool?.name ?? recordOrNull(tool?.function)?.name)) {
      changed = true;
      continue;
    }

    if (Array.isArray(tool?.functionDeclarations)) {
      const declarations = tool.functionDeclarations.filter((value) => allowed(recordOrNull(value)?.name));

      if (declarations.length !== tool.functionDeclarations.length) {
        changed = true;

        if (declarations.length > 0) {
          tools.push({ ...tool, functionDeclarations: declarations });
        }

        continue;
      }
    }

    tools.push(item);
  }

  if (changed) {
    payload.tools = tools;
  }

  return changed;
}

/**
 * Служебный токен действует только на маршрутах каталога этого запуска.
 * CLI выбирает операцию модели, но не адрес и не заголовок с ключом сервиса.
 * Причина отказа идёт только в журнал: ответ Harness одинаков для всех причин.
 */
function targetCheck(
  request: IncomingMessage,
  providers: ReadonlyMap<string, Provider>,
  token: string,
): TargetCheck {
  const relative = /^\/(?<id>grigdesk-[a-f\d]{24})(?<api>\/[^?#]+)(?:\?alt=sse)?$/u.exec(request.url || '');
  const provider = providers.get(relative?.groups?.id || '');
  const api = relative?.groups?.api || '';
  const authHeader = AUTH_HEADERS.get(provider?.authType || '');
  const credential = provider?.credential;
  const auth = authHeader === 'authorization' ? `Bearer ${token}` : token;

  if (request.method !== 'POST') {
    return { refusal: 'method' };
  }

  if (!provider || !credential || !authHeader) {
    return { refusal: 'route' };
  }

  if (request.headers[authHeader] !== auth) {
    return { refusal: 'token' };
  }

  if (!API_PATHS.get(provider.protocol)?.test(api)) {
    return { refusal: 'path' };
  }

  const url = new URL(provider.baseUrl);

  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    return { refusal: 'baseUrl' };
  }

  url.pathname = url.pathname.replace(/\/$/u, '') + api;

  if (provider.protocol === 'gemini' && request.url?.endsWith('?alt=sse')) {
    url.searchParams.set('alt', 'sse');
  }

  const headers = new Headers({ 'content-type': 'application/json' });

  for (const header of ['accept', 'anthropic-version', 'anthropic-beta']) {
    const value = request.headers[header];

    if (typeof value === 'string') {
      headers.set(header, value);
    }
  }

  headers.set(authHeader, authHeader === 'authorization' ? `Bearer ${credential}` : credential);

  return {
    target: {
      url,
      headers,
      models: provider.models,
      protocol: provider.protocol,
      api,
    },
  };
}

/**
 * Тело ограничено до отправки провайдеру. Отмена ACP закрывает входящий сокет,
 * а его закрытие прерывает исходящий HTTP и поток ответа модели. Каждый отказ
 * пишется в журналом с причиной и кодом ошибки: заголовки с токенами туда не входят.
 */
async function forward(
  request: IncomingMessage,
  response: ServerResponse,
  target: Target,
  allow: (payload: unknown) => boolean,
  log: QwenGatewayLog | undefined,
  workflow: boolean,
) {
  const abort = new AbortController();

  response.once('close', () => abort.abort());

  const chunks: Buffer[] = [];
  let bytes = 0;

  try {
    for await (const chunk of request) {
      const data = Buffer.from(chunk);

      bytes += data.length;

      if (bytes > REQUEST_MAX_BYTES) {
        log?.warn?.({ bytes }, 'Qwen: шлюз отклонил запрос Harness сверх лимита тела.');
        response.writeHead(413).end();

        return;
      }

      chunks.push(data);
    }
  } catch {
    // Клиент оборвал тело: ответ читать уже некому.
    return;
  }

  const body = Buffer.concat(chunks, bytes);
  let payload: unknown;

  try {
    payload = JSON.parse(body.toString('utf8'));
  } catch {
    log?.warn?.({ bytes }, 'Qwen: шлюз получил от Harness тело без JSON.');
    response.writeHead(400).end();

    return;
  }

  const model = target.protocol === 'gemini' ? /\/models\/([^/:]+):/u.exec(target.api)?.[1]
    : isRecord(payload) ? payload.model : null;

  if (typeof model !== 'string' || !target.models.has(model)) {
    log?.warn?.(
      { api: target.api, model: typeof model === 'string' ? model : null },
      'Qwen: шлюз отклонил модель вне закреплённого маршрута.',
    );
    response.writeHead(403).end();

    return;
  }

  if (!allow(payload)) {
    log?.warn?.({ api: target.api }, 'Qwen: рабочий MCP не объявлен в инструментах Harness.');
    response.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({
      error: {
        code: 'grigdesk_work_mcp_unavailable',
        message: 'GrigDesk work MCP unavailable',
      },
    }));

    return;
  }

  let upstream: Response;

  try {
    upstream = await fetch(target.url, {
      method: 'POST',
      headers: target.headers,
      body: filterDelegationTools(payload, workflow) ? JSON.stringify(payload) : body,
      redirect: 'error',
      signal: abort.signal,
    });
  } catch (error) {
    log?.warn?.(
      { api: target.api, code: errorCode(error) },
      'Qwen: шлюз не получил ответ сервиса моделей.',
    );
    response.writeHead(502).end();

    return;
  }

  const headers: Record<string, string> = {};

  for (const name of ['content-type', 'retry-after']) {
    const value = upstream.headers.get(name);

    if (value) {
      headers[name] = value;
    }
  }

  response.writeHead(upstream.status, headers);

  if (!upstream.body) {
    response.end();

    return;
  }

  try {
    await pipeline(Readable.fromWeb(upstream.body as ReadableStream<Uint8Array>), response,
      { signal: abort.signal });
  } catch (error) {
    if (!abort.signal.aborted) {
      log?.warn?.(
        { api: target.api, code: errorCode(error) },
        'Qwen: поток ответа сервиса моделей оборвался.',
      );
    }

    response.destroy();
  }
}

/**
 * Harness получает токен одного запуска, привязанный к маршруту и моделям.
 * Ключ внешнего сервиса остаётся у серверного шлюза. Пока рабочий MCP обязателен,
 * защёлка ждёт первый запрос с инструментами: без него ход не начинается, чтобы
 * агент не отчитался о работе, которую физически не мог выполнить.
 */
export async function openQwenModelGateway(
  snapshot: QwenSnapshot,
  requireWorkMcp = false,
  log?: QwenGatewayLog,
  workflow = false,
) {
  const token = randomBytes(32).toString('hex');
  const providers = new Map<string, Provider>();
  let workMcp = requireWorkMcp ? 'pending' : 'ready';

  for (const model of snapshot.models) {
    const provider = qwenModelProvider(model);

    const credential = provider && process.env[provider.envKey];

    if (provider && credential) {
      const existing = providers.get(provider.id);
      const id = String(model.entry.id);

      if (existing) {
        existing.models.add(id);
      } else {
        providers.set(provider.id, {
          ...provider,
          credential,
          models: new Set([id]),
        });
      }
    }
  }

  const server = createServer((request, response) => {
    let check: TargetCheck;

    try {
      check = targetCheck(request, providers, token);
    } catch (error) {
      log?.warn?.({ code: errorCode(error) }, 'Qwen: шлюз не разобрал запрос Harness.');
      response.writeHead(400).end();

      return;
    }

    if ('refusal' in check) {
      log?.warn?.({ reason: check.refusal }, 'Qwen: шлюз отклонил запрос Harness.');
      response.writeHead(403).end();

      return;
    }

    void forward(request, response, check.target, (payload) => {
      const advertised = advertisesWorkMcp(payload);

      if (workMcp === 'pending' && advertised !== null) {
        workMcp = advertised ? 'ready' : 'unavailable';
      }

      return workMcp !== 'unavailable';
    }, log, workflow).catch((error: unknown) => {
      log?.warn?.({ code: errorCode(error) }, 'Qwen: шлюз не обработал запрос Harness.');

      if (!response.headersSent) {
        response.writeHead(502).end();
      } else {
        response.destroy();
      }
    });
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  const address = server.address();

  if (!address || typeof address === 'string') {
    server.close();

    throw new Error('Qwen: локальный шлюз моделей не запустился.');
  }

  return {
    origin: `http://127.0.0.1:${address.port}`,
    token,
    workMcpUnavailable: () => workMcp === 'unavailable',
    close() {
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));

      server.closeAllConnections();

      return closed;
    },
  };
}
