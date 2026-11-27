import { createHash, randomBytes, randomUUID } from 'node:crypto';

import { recordOrEmpty as record } from '../../../../shared/lib/objects.ts';
import { BrowserCredentialError } from '../executorCredentials.ts';
import { isolatedFetch } from '../isolatedFetch.ts';
import { encodeQwenCloudQuotaToken } from './cloudQuotaToken.ts';

const AUTH = 'https://t.qwencloud.com';
export const QWEN_CLOUD_ACCOUNT = 'https://account.qwencloud.com';
const QWEN_CLOUD_LOGIN_MS = 300_000;

type Poll =
  | { state: 'waiting' | 'slow_down' }
  | { state: 'ready'; session: CloudAccount };

export interface CloudAccount {
  account: string;
  storedQuotaToken: string;
  expiresAt: number;
}

export interface CloudDevice {
  clientId: string;
  verifier: string;
  deviceToken: string;
  url: string;
  interval: number;
  expiresIn: number;
}

/**
 * Используем тот же device flow с PKCE, что QwenCloud CLI. Внешняя ссылка может
 * вести только в кабинет QwenCloud. Значения запроса и внешние ошибки не публикуются.
 */
export function cloudDeviceFlow(fetcher: typeof fetch = isolatedFetch) {
  /**
   * Считываем код состояния даже при отказе поставщика. Перенаправления
   * запрещены, чтобы одноразовые параметры не ушли на другой домен.
   */
  const post = async (route: 'code' | 'token', query: Record<string, string>) => {
    const url = new URL(`/cli/device/${route}`, AUTH);

    url.search = new URLSearchParams(query).toString();

    const response = await fetcher(url, {
      method: 'POST',
      redirect: 'error',
      headers: { 'User-Agent': 'GrigDesk' },
    });
    const body = record(await response.json());

    return { ok: response.ok, body };
  };

  return {
    /**
     * Независимый идентификатор устройства и одноразовый verifier остаются на сервере.
     * Браузер получает только ссылку подтверждения и срок повторного опроса.
     */
    async start(): Promise<CloudDevice> {
      const clientId = randomUUID();
      const verifier = randomBytes(32).toString('base64url');
      const { ok, body } = await post('code', {
        client_id: clientId,
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        code_challenge_method: 'S256',
      });
      const { Token, VerificationUrl, Interval, ExpiresIn } = record(body.Data);
      const url = typeof VerificationUrl === 'string' ? URL.parse(VerificationUrl) : null;

      if (!ok || body.Success !== true || typeof Token !== 'string' || !Token || Token.length > 8192
        || url?.origin !== QWEN_CLOUD_ACCOUNT || url.username || url.password
        || typeof Interval !== 'number' || !Number.isFinite(Interval) || Interval <= 0
        || typeof ExpiresIn !== 'number' || !Number.isFinite(ExpiresIn) || ExpiresIn <= 0) {
        throw new BrowserCredentialError('unavailable');
      }

      return {
        clientId,
        verifier,
        deviceToken: Token,
        url: url.href,
        interval: Math.max(1000, Math.ceil(Interval * 1000)),
        expiresIn: Math.min(QWEN_CLOUD_LOGIN_MS, Math.floor(ExpiresIn * 1000)),
      };
    },

    /**
     * Данные аккаунта принимаются из ответа сервера на исходный PKCE verifier.
     * Для привязки ключей сохраняем хеш стабильного идентификатора аккаунта.
     */
    async poll(device: CloudDevice): Promise<Poll> {
      const { ok, body } = await post('token', {
        client_id: device.clientId,
        token: device.deviceToken,
        code_verifier: device.verifier,
      });
      const data = record(body.Data);
      const status = String(data.Status ?? body.status ?? '').toLowerCase();

      if (status === 'slow_down') {
        return { state: 'slow_down' };
      }

      if (status === 'expired_token' || status === 'access_denied') {
        throw new BrowserCredentialError(status);
      }

      if (ok && status === 'authorization_pending') {
        return { state: 'waiting' };
      }

      const credentials = record(data.Credentials ?? body.credentials);
      const user = record(credentials.User ?? credentials.user);
      const account = user.AliyunId || user.aliyunId || user.Id || user.id;
      const storedQuotaToken = encodeQwenCloudQuotaToken(credentials.AccessToken ?? credentials.access_token);
      const expiresAt = Date.parse(String(credentials.ExpireTime ?? credentials.expire_time ?? ''));

      if (!ok || status !== 'complete' || !account
        || !['string', 'number'].includes(typeof account)
        || !storedQuotaToken
        || !Number.isFinite(expiresAt)) {
        throw new BrowserCredentialError('unavailable');
      }

      return {
        state: 'ready',
        session: {
          account: createHash('sha256').update(String(account)).digest('hex'),
          storedQuotaToken,
          expiresAt,
        },
      };
    },
  };
}
