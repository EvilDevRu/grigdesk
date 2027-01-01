import type { Page, Request } from 'playwright-core';

import { isPlainRecord } from '../../../../shared/lib/objects.ts';

const REQUEST_LIMIT = 200;
const ERROR_LIMIT = 50;
const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'OTHER']);
const RESOURCES = new Set([
  'document', 'stylesheet', 'image', 'media', 'font', 'script', 'texttrack', 'xhr', 'fetch',
  'eventsource', 'manifest', 'ping', 'beacon', 'other',
]);
const PATH_PARTS = new Set([
  '', 'api', 'auth', 'login', 'logout', 'session', 'token', 'users', 'projects', 'search', 'list',
  'table', 'data', 'status', 'assets', 'null', 'undefined', 'NaN', ':id', ':value', ':more',
]);
const ERROR_NAMES = new Set([
  'Error', 'TypeError', 'ReferenceError', 'SyntaxError', 'RangeError', 'URIError', 'AbortError',
]);

interface HttpEntry {
  ms: number;
  method: string;
  resource: string;
  scope: 'origin' | 'host' | 'external';
  path: string | null;
  status: number | null;
  outcome: 'pending' | 'finished' | 'failed' | 'cancelled';
}

interface ErrorEntry {
  ms: number;
  source: 'pageerror' | 'console';
  name: string;
  reason: 'null-read' | 'undefined-read' | 'other';
}

interface Recording {
  url: Pick<URL, 'origin' | 'hostname' | 'protocol'>;
  started: number;
  requests: HttpEntry[];
  pending: WeakMap<Request, HttpEntry>;
  errors: ErrorEntry[];
  dropped: number;
}

/**
 * У произвольного сайта нет доверенного каталога маршрутов. Сохраняем только
 * известные служебные сегменты и форму пути, включая пустой или неверный id.
 */
function maskedPath(path: string): string {
  const parts = path.split('/', 17);

  if (parts.length === 17) {
    parts[16] = ':more';
  }

  return parts.map((part) => {
    if (PATH_PARTS.has(part)) {
      return part;
    }

    return /^\d+$/u.test(part) ? ':id' : ':value';
  }).join('/');
}

/**
 * Параметры, значения заголовков, тело и исходный текст исключений не попадают в журнал.
 * Для API на соседнем порту того же хоста доступна та же маска пути, что для страницы.
 */
function describe(request: Request, recording: Recording): HttpEntry | null {
  const url = URL.parse(request.url());

  if (!url || !['http:', 'https:'].includes(url.protocol)) {
    return null;
  }

  const base = recording.url;
  const host = url.protocol === base.protocol && url.hostname === base.hostname;
  const method = request.method();
  const resource = request.resourceType();

  return {
    ms: elapsed(recording),
    method: METHODS.has(method) ? method : 'OTHER',
    resource: RESOURCES.has(resource) ? resource : 'other',
    scope: url.origin === base.origin ? 'origin' : host ? 'host' : 'external',
    path: host ? maskedPath(url.pathname) : null,
    status: null,
    outcome: 'pending',
  };
}

function elapsed(recording: Recording) {
  return Math.floor(performance.now() - recording.started);
}

/**
 * Запись принадлежит одной выдаче вкладки. Новое измерение получает свой
 * индекс запросов, поэтому запоздалый ответ не попадёт в следующую проверку.
 */
export function createBrowserRequests(page: Page, allowed: () => boolean) {
  let recording: Recording | null = null;

  const clear = () => {
    recording = null;
  };

  /**
   * Для ошибок сохраняем только классификацию. Сообщение, стек и аргументы
   * консоли могут содержать адрес страницы, пользовательские данные и ключи.
   */
  function error(source: ErrorEntry['source'], name: string, text: string) {
    if (!recording || !allowed()) {
      return;
    }

    if (recording.errors.length >= ERROR_LIMIT) {
      recording.dropped++;

      return;
    }

    const read = /Cannot read properties of (null|undefined)\b/u.exec(text)?.[1];

    recording.errors.push({
      ms: elapsed(recording),
      source,
      name: ERROR_NAMES.has(name) ? name : 'Error',
      reason: read === 'null' ? 'null-read' : read === 'undefined' ? 'undefined-read' : 'other',
    });
  }

  page.on('request', (request) => {
    if (!recording || !allowed()) {
      return;
    }

    const row = describe(request, recording);

    if (!row) {
      return;
    }

    if (recording.requests.length >= REQUEST_LIMIT) {
      recording.dropped++;

      return;
    }

    recording.requests.push(row);
    recording.pending.set(request, row);
  });
  page.on('response', (response) => {
    const row = recording?.pending.get(response.request());

    if (row && allowed()) {
      row.status = response.status();
    }
  });
  page.on('requestfinished', (request) => {
    const row = recording?.pending.get(request);

    if (row && allowed()) {
      row.outcome = 'finished';
    }
  });
  page.on('requestfailed', (request) => {
    const row = recording?.pending.get(request);

    if (row && allowed()) {
      row.outcome = request.failure()?.errorText === 'net::ERR_ABORTED' ? 'cancelled' : 'failed';
    }
  });
  page.on('pageerror', (exception) => error('pageerror', exception.name, exception.message));
  page.on('console', (message) => {
    if (recording && allowed() && message.type() === 'error') {
      const text = message.text().slice(0, 2000);

      error('console', text.split(':', 1)[0]!, text);
    }
  });
  page.on('close', clear);
  page.on('crash', clear);

  return {
    clear,
    navigated(url: string) {
      if (recording && (!allowed() || URL.parse(url)?.origin !== recording.url.origin)) {
        clear();
      }
    },
    /**
     * Только явное начало создаёт окно наблюдения. При потере доступа
     * пустой результат мог бы ошибочно подтвердить отсутствие запросов.
     */
    read(start?: true) {
      if (!allowed()) {
        throw new Error('access_revoked');
      }

      if (start) {
        const { origin, hostname, protocol } = new URL(page.mainFrame().url());

        recording = {
          url: {
            origin,
            hostname,
            protocol,
          },
          started: performance.now(),
          requests: [],
          pending: new WeakMap(),
          errors: [],
          dropped: 0,
        };
      }

      if (!recording) {
        throw new Error('browser_recording_missing');
      }

      return {
        ok: true,
        elapsedMs: elapsed(recording),
        dropped: recording.dropped,
        truncated: recording.dropped > 0,
        requests: structuredClone(recording.requests),
        errors: structuredClone(recording.errors),
        untrusted: true,
      };
    },
  };
}

/**
 * Снова проверяем форму на границе CLI, чата и MCP. Служебные поля
 * и произвольный текст из транспорта не должны расширять результат.
 */
export function publicRequestLog(value: Record<string, unknown>) {
  const { elapsedMs, dropped, requests, errors } = value;
  const count = (n: unknown): n is number => Number.isSafeInteger(n) && Number(n) >= 0;
  const invalid = { ok: false, error: 'browser_result_invalid' } as const;

  if (!count(elapsedMs) || !count(dropped) || value.truncated !== (dropped > 0)
    || !Array.isArray(requests) || requests.length > REQUEST_LIMIT
    || !Array.isArray(errors) || errors.length > ERROR_LIMIT) {
    return invalid;
  }

  const http = [];
  const failures = [];

  for (const row of requests) {
    if (!isPlainRecord(row)) {
      return invalid;
    }

    const { ms, method, resource, scope, path, status, outcome } = row;

    if (!count(ms) || ms > elapsedMs || typeof method !== 'string' || !METHODS.has(method)
      || typeof resource !== 'string' || !RESOURCES.has(resource)
      || (scope !== 'origin' && scope !== 'host' && scope !== 'external')
      || (scope === 'external' ? path !== null
        : typeof path !== 'string' || !path.startsWith('/') || path !== maskedPath(path))
      || (status !== null && (!count(status) || status > 599))
      || !['pending', 'finished', 'failed', 'cancelled'].includes(outcome as string)) {
      return invalid;
    }

    http.push({
      ms,
      method,
      resource,
      scope,
      path,
      status,
      outcome,
    });
  }

  for (const row of errors) {
    if (!isPlainRecord(row)) {
      return invalid;
    }

    const { ms, source, name, reason } = row;

    if (!count(ms) || ms > elapsedMs || (source !== 'console' && source !== 'pageerror')
      || typeof name !== 'string' || !ERROR_NAMES.has(name)
      || !['null-read', 'undefined-read', 'other'].includes(reason as string)) {
      return invalid;
    }

    failures.push({
      ms,
      source,
      name,
      reason,
    });
  }

  return {
    ok: true as const,
    elapsedMs,
    dropped,
    truncated: dropped > 0,
    requests: http,
    errors: failures,
    untrusted: true,
  };
}
