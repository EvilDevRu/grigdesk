import fp from 'fastify-plugin';
import compress from '@fastify/compress';
import type { FastifyInstance, FastifyReply } from 'fastify';

export interface HttpCompressionPluginOptions {
  // Начальное значение тумблера: сборка приложения читает его из prefs.
  enabled: boolean;
}

export interface HttpCompressionControl {
  // Применяет правило к ответам, которые ещё не дошли до отправки.
  setEnabled(enabled: boolean): void;
  isEnabled(): boolean;
}

const ENCODINGS = ['zstd', 'br', 'gzip', 'deflate', 'identity'] as const;
const STRUCTURED_TYPES = /^application\/(?:javascript|(?:[^/]+\+)?(?:json|xml|text))$/u;
const VARY_HEADERS = ['accept-encoding', 'x-no-compression'];
const GZIP_TOKEN = /^\s*(?:x-)?gzip\s*(?:;|$)/iu;
const WILDCARD_TOKEN = /^\s*\*\s*(?:;|$)/u;

/**
 * Сохраняет действующие ключи кэша, например Accept и Origin.
 * Одна и та же разбивка нужна для сжатого и обычного ответа, в том числе при выключенном тумблере.
 */
function varyByCompression(reply: FastifyReply): void {
  const vary = String(reply.getHeader('vary') ?? '');
  const fields = new Set(vary.toLowerCase().split(',').map((field) => field.trim()));

  if (!fields.has('*')) {
    const missing = VARY_HEADERS.filter((header) => !fields.has(header));

    reply.header('Vary', [vary, ...missing].filter(Boolean).join(', '));
  }
}

/**
 * Плагин читает wildcard как gzip. Если клиент отдельно указал gzip,
 * его явный вес должен иметь приоритет над wildcard.
 */
function preferExplicitGzip(accept: string): string {
  const tokens = accept.split(',');

  if (tokens.some((token) => GZIP_TOKEN.test(token))) {
    return tokens.filter((token) => !WILDCARD_TOKEN.test(token)).join(',');
  }

  return accept;
}

/**
 * Сжатие подключается до маршрутов. Политика читается перед onSend плагина,
 * когда известны тип и статус ответа, а обработчик уже мог поменять тумблер.
 */
async function httpCompressionPlugin(
  fastify: FastifyInstance,
  opts: HttpCompressionPluginOptions,
): Promise<void> {
  let enabled = opts.enabled;

  await fastify.register(compress, {
    globalDecompression: false,
    encodings: [...ENCODINGS],
    respectNoTransform: true,
  });

  fastify.decorate('httpCompression', {
    setEnabled(value: boolean) {
      enabled = value;
    },
    isEnabled: () => enabled,
  } satisfies HttpCompressionControl);

  fastify.addHook('onSend', (request, reply, _payload, done) => {
    const type = String(reply.getHeader('content-type') ?? '').split(';', 1)[0]!.trim().toLowerCase();
    const isText = (type.startsWith('text/') && type !== 'text/event-stream') || STRUCTURED_TYPES.test(type);
    const status = reply.statusCode;
    const eligible = status >= 200 && status < 300 && status !== 206 && isText
      && !reply.hasHeader('accept-ranges') && !reply.hasHeader('content-range')
      && !reply.hasHeader('content-disposition') && !reply.hasHeader('set-cookie');
    const accept = request.headers['accept-encoding'];

    if (eligible) {
      varyByCompression(reply);
    }

    if (!enabled || !eligible) {
      request.headers['x-no-compression'] = '1';
    } else if (accept?.includes('*')) {
      request.headers['accept-encoding'] = preferExplicitGzip(accept);
    }

    done();
  });
}

export default fp(httpCompressionPlugin, { name: 'grigdesk-http-compression' });
