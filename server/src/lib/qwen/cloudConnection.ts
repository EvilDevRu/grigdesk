import { randomUUID } from 'node:crypto';
import path from 'node:path';

import type { BrowserCredentialResult } from '../../../../shared/chat/browserCredentialContracts.ts';
import { recordOrEmpty as record } from '../../../../shared/lib/objects.ts';
import { accessStateDirectory, readPrivate } from '../accessProfiles/store.ts';
import type { AccessConfig } from '../accessProfiles/types.ts';
import { writeDurableFile } from '../durableFile.ts';
import { isWritableEnvValue, readEnvFile } from '../envFile.ts';
import {
  applyCredentialValues, BrowserCredentialError, declaredCredentials,
  type BrowserCredentialCapability, type BrowserCredentialContext,
} from '../executorCredentials.ts';
import { withPathLock } from '../pathLock.ts';
import {
  cloudDeviceFlow, QWEN_CLOUD_ACCOUNT, type CloudAccount, type CloudDevice,
} from './cloudDeviceFlow.ts';
import { QWEN_SERVICE_ENV, QWENCLOUD_PLAN_EDITION, QWENCLOUD_QUOTA_TOKEN } from './services.ts';
import { qwenCredentials, readQwenSnapshot } from './settings.ts';

const MODEL_KEY = 'DASHSCOPE_API_KEY';
const ENV_NAMES = [QWEN_SERVICE_ENV, QWENCLOUD_PLAN_EDITION, MODEL_KEY, QWENCLOUD_QUOTA_TOKEN];
const MAX_ATTEMPTS = 16;

interface SavedKey {
  id: string;
  account: string;
  value: string;
}

interface Attempt {
  device: CloudDevice;
  envPath: string;
  expiresAt: number;
  nextPollAt: number;
  expected: Record<string, string | null>;
  prior: string | null;
  session?: CloudAccount;
}

const savedKeysPath = (config: unknown) =>
  path.join(accessStateDirectory(record(config) as AccessConfig), 'qwencloud', 'keys.json');

const envSnapshot = (env: NodeJS.ProcessEnv) =>
  Object.fromEntries(ENV_NAMES.map((name) => [name, env[name] ?? null]));

const isIndividual = (values: Record<string, string | null>) =>
  values[QWEN_SERVICE_ENV] === 'qwencloud-token' && values[QWENCLOUD_PLAN_EDITION] !== 'team';

const forBrowser = ({ id, value }: Pick<SavedKey, 'id' | 'value'>, current = false) => ({
  id,
  preview: value.length >= 12 ? `${value.startsWith('sk-sp-') ? 'sk-sp-' : ''}…${value.slice(-4)}` : '••••',
  ...(current ? { current } : {}),
});

/**
 * Мастер хранит незавершённый вход в памяти. Обмен ключом модели привязан к
 * аккаунту, который подтвердил вход, и к ревизии файла доступа на момент старта.
 */
export function qwenCloudConnection(fetcher?: typeof fetch, now = Date.now): BrowserCredentialCapability {
  const flow = cloudDeviceFlow(fetcher);
  const attempts = new Map<string, Attempt>();
  let starting = 0;

  /**
   * Сохранённые ключи выбираются только внутри подтверждённого аккаунта.
   * Текущий ручной ключ можно импортировать после явного выбора человеком.
   */
  async function choices(attempt: Attempt, config: unknown): Promise<BrowserCredentialResult> {
    const all = await readPrivate<SavedKey[]>(savedKeysPath(config)) ?? [];
    const keys = all
      .filter((key) => key.account === attempt.session?.account)
      .map((key) => forBrowser(key, key.value === attempt.prior));

    if (attempt.prior && !all.some((key) => key.value === attempt.prior)) {
      keys.unshift(forBrowser({ id: 'current', value: attempt.prior }, true));
    }

    return { state: 'ready', keys };
  }

  /**
   * Ограничиваем число незавершённых входов, а их секреты удаляем по таймеру.
   * Снимок файла берётся до внешнего запроса, чтобы поздний вход не затёр новые настройки.
   */
  async function start(context: BrowserCredentialContext): Promise<BrowserCredentialResult> {
    if (attempts.size + starting >= MAX_ATTEMPTS) {
      throw new BrowserCredentialError('unavailable');
    }

    starting += 1;

    try {
      const expected = envSnapshot(await readEnvFile(context.envPath));
      const active = envSnapshot(context.env);
      const activeKey = active[MODEL_KEY];
      const prior = isIndividual(active) && activeKey && isWritableEnvValue(activeKey) ? activeKey : null;
      const device = await flow.start();
      const id = randomUUID();

      attempts.set(id, {
        device,
        envPath: context.envPath,
        expiresAt: now() + device.expiresIn,
        nextPollAt: now() + device.interval,
        expected,
        prior,
      });
      setTimeout(() => attempts.delete(id), device.expiresIn).unref();

      return {
        state: 'open',
        attemptId: id,
        url: device.url,
        retryMs: device.interval,
      };
    } finally {
      starting -= 1;
    }
  }

  /**
   * Сервер соблюдает интервал опроса независимо от частоты запросов вкладки.
   * После подтверждения браузер получает маски ключей, а токен остаётся в попытке.
   */
  async function poll(attempt: Attempt, config: unknown): Promise<BrowserCredentialResult> {
    if (!attempt.session && now() >= attempt.nextPollAt) {
      const result = await flow.poll(attempt.device);

      if (result.state === 'ready') {
        attempt.session = result.session;
      } else {
        if (result.state === 'slow_down') {
          attempt.device.interval += 5000;
        }

        attempt.nextPollAt = now() + attempt.device.interval;
      }
    }

    return attempt.session ? choices(attempt, config)
      : { state: 'waiting', retryMs: Math.max(250, attempt.nextPollAt - now()) };
  }

  /**
   * Сохраняем ключ в приватном списке. Публикация действующего ключа и токена
   * выполняется одним CAS в штатном .env, поэтому новое подключение применяется целиком.
   */
  async function save(attempt: Attempt, input: Record<string, unknown>, context: BrowserCredentialContext) {
    const session = attempt.session;

    if (!session || session.expiresAt <= now()) {
      throw new BrowserCredentialError('expired_token');
    }

    const file = savedKeysPath(context.config);

    await withPathLock(file, async () => {
      if (attempt.expiresAt <= now() || session.expiresAt <= now()) {
        throw new BrowserCredentialError('expired_token');
      }

      const keys = await readPrivate<SavedKey[]>(file) ?? [];
      const candidate = typeof input.key === 'string' ? input.key.trim() : '';
      const selected = keys.find((row) => row.account === session.account && row.id === input.keyId);
      const current = input.keyId === 'current' && !keys.some((row) => row.value === attempt.prior)
        ? attempt.prior : null;
      const key = input.keyId ? selected?.value ?? current : candidate;

      if (!key || !isWritableEnvValue(key)) {
        throw new BrowserCredentialError('invalid_key');
      }

      if (keys.some((row) => row.account !== session.account && row.value === key)) {
        throw new BrowserCredentialError('key_account_conflict');
      }

      const latest = await readEnvFile(context.envPath);

      if (ENV_NAMES.some((name) => (latest[name] ?? null) !== attempt.expected[name])) {
        throw new BrowserCredentialError('conflict');
      }

      if (!keys.some((row) => row.account === session.account && row.value === key)) {
        const added = {
          id: randomUUID(),
          account: session.account,
          value: key,
        };

        await writeDurableFile(file, JSON.stringify([...keys, added]));
      }

      const declarations = await declaredCredentials({ credentials: qwenCredentials }, context.config);
      const result = await applyCredentialValues({
        declarations,
        input: {
          [QWEN_SERVICE_ENV]: 'qwencloud-token',
          [QWENCLOUD_PLAN_EDITION]: 'individual',
          [MODEL_KEY]: key,
          [QWENCLOUD_QUOTA_TOKEN]: session.storedQuotaToken,
        },
        envPath: context.envPath,
        env: context.env,
        expected: attempt.expected,
      });

      if (!result.ok) {
        throw new BrowserCredentialError(result.error === 'env_file_conflict' ? 'conflict' : 'unavailable');
      }
    });
  }

  return {
    name: 'QwenCloud',
    origin: QWEN_CLOUD_ACCOUNT,
    /**
     * Мастер применяет автоматическое подключение. При ручном каталоге
     * его настройки не должны подменять определённые пользователем маршруты.
     */
    available(config) {
      try {
        return readQwenSnapshot(config).automatic;
      } catch {
        return false;
      }
    },
    /**
     * Одна попытка сериализует poll, cancel и commit. Просроченный вход или
     * сменившееся хранилище не могут использовать оставшийся в памяти секрет.
     */
    async handle(value, context) {
      const input = record(value);

      if (input.action === 'start') {
        return start(context);
      }

      const id = input.attemptId;

      if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/u.test(id)) {
        throw new BrowserCredentialError('invalid');
      }

      return withPathLock(`qwencloud:${id}`, async () => {
        const attempt = attempts.get(id);

        if (!attempt || attempt.envPath !== context.envPath || attempt.expiresAt <= now()) {
          throw new BrowserCredentialError('expired_token');
        }

        if (input.action === 'poll') {
          return poll(attempt, context.config);
        }

        if (input.action === 'save') {
          await save(attempt, input, context);
          attempts.delete(id);

          return { state: 'saved' };
        }

        if (input.action === 'cancel') {
          attempts.delete(id);

          return { state: 'cancelled' };
        }

        throw new BrowserCredentialError('invalid');
      });
    },
  };
}
