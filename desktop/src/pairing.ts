import { desktopText, desktopLocale } from './locale.ts';
import https from 'node:https';
import { createSecureContext } from 'node:tls';
import { createPrivateKey } from 'node:crypto';
import { clientFailureText } from '../../shared/client/clientShell.ts';
import { decodePairing } from '../../shared/client/pairingPayload.ts';
import { API_VERSION } from '../../shared/client/apiVersion.ts';
import type { DeviceIdentity, IdentityStore } from '../../shared/desktop/deviceIdentity.ts';
import { pinnedAgent } from './pipe/upstream.ts';
import { versionFailure } from './pipe/versionGate.ts';
import type { Profiles } from './profiles.ts';

/**
 * Привязка и hello используют тот же TLS-агент, что обычная труба.
 * Ответ ограничен мегабайтом, ошибки не включают секретный запрос или адрес машины.
 */
export async function pinnedJson(options: {
  address: string;
  fp: string;
  identity: DeviceIdentity;
}, pathname: string, body?: unknown): Promise<Record<string, unknown>> {
  if (pathname === '/api/client/pair') {
    for (const [label, input] of [['key', { key: options.identity.key }], ['cert', { cert: options.identity.cert }],
      ['pair', { key: options.identity.key, cert: options.identity.cert }]] as const) {
      try {
        createSecureContext(input);
        console.error('[night tls] secure context ' + label + ' passed');
      } catch (error) {
        console.error('[night tls] secure context ' + label + ' ' + String(error).slice(0, 300));
      }
    }
    try {
      const key = createPrivateKey(options.identity.key).export({ type: 'sec1', format: 'pem' });
      createSecureContext({ key, cert: options.identity.cert });
      console.error('[night tls] secure context SEC1 passed');
    } catch (error) {
      console.error('[night tls] secure context SEC1 ' + String(error).slice(0, 300));
    }
  }
  const agent = pinnedAgent(options);

  try {
    return await new Promise((resolve, reject) => {
      const request = https.request(new URL(pathname, options.address), {
        agent,
        method: body === undefined ? 'GET' : 'POST',
        headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      }, (response) => {
        const failure = versionFailure(API_VERSION, response.headers['x-grigdesk-api']);
        let text = '';

        response.on('data', (chunk: Buffer) => {
          text += chunk.toString();

          if (text.length > 1024 * 1024) {
            request.destroy(new Error(desktopText('desktop.pairingResponseTooLarge')));
          }
        });
        response.on('end', () => {
          try {
            const value = JSON.parse(text) as Record<string, unknown>;

            if (failure || response.statusCode !== 200) {
              console.error('[night tls] response ' + JSON.stringify({ route: pathname, status: response.statusCode, api: response.headers['x-grigdesk-api'], code: failure || value.error }));
              reject(new Error(clientFailureText(failure || value.error, desktopLocale())));
            } else {
              resolve(value);
            }
          } catch {
            reject(new Error(desktopText('desktop.pairingInvalidResponse')));
          }
        });
        response.on('error', reject);
      });

      request.setTimeout(3000, () => request.destroy(new Error(desktopText('desktop.pairingTimeout'))));
      request.on('error', (error) => {
        console.error('[night tls] request ' + JSON.stringify({ route: pathname, name: error.name, code: (error as NodeJS.ErrnoException).code, reason: (error as { reason?: string }).reason, message: error.message.slice(0, 400), type: error.constructor.name }));
        reject(new Error(clientFailureText(
        error.message === 'identityMismatch' ? error.message : (error as NodeJS.ErrnoException).code,
        desktopLocale(),
      )));
      });
      request.end(body === undefined ? undefined : JSON.stringify(body));
    });
  } finally {
    agent.destroy();
  }
}

/**
 * Одна личность установки переиспользуется при потере ответа и повторе кода.
 * Профиль появляется лишь после pin-проверенного pair и подтверждения hello.
 */
export function createPairing(options: {
  profiles: Profiles;
  identity: IdentityStore;
  directory: string;
}) {
  return {
    /**
     * Код используется только внутри pin-проверенного TLS-запроса.
     * Повтор привязки возвращает тот же публичный профиль.
     */
    async addByPairing(text: string) {
      const payload = decodePairing(text);
      let identity: DeviceIdentity;

      try {
        identity = await options.identity.create(options.directory, 'GrigDesk');
      } catch (error) {
        if ((error as Error).message === 'secure_store_unavailable') {
          throw new Error(desktopText('desktop.secureStoreUnavailable'));
        }

        throw error;
      }

      const connection = {
        address: `https://${payload.host}:${payload.port}`,
        fp: payload.fp,
        identity,
      };

      await pinnedJson(connection, '/api/client/pair', { code: payload.code });

      const hello = await pinnedJson(connection, '/api/client/hello');

      if (hello.fp !== payload.fp || typeof hello.name !== 'string') {
        throw new Error(desktopText('desktop.wrongServer'));
      }

      return options.profiles.add({
        name: hello.name,
        kind: 'remote',
        address: connection.address,
        fp: payload.fp,
      });
    },
  };
}
