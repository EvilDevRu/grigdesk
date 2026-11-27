import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse, type ParseError } from 'jsonc-parser';

import { isRecord } from '../../../../shared/lib/objects.ts';
import type { DeepSeekRuntimeConfig } from '../deepseek/runtimeProcess.ts';
import {
  ALIBABA_QUOTA_TOKEN, DEFAULT_QWEN_SERVICE, QWEN_SERVICE_ENV, QWENCLOUD_QUOTA_TOKEN,
  qwenQuotaCredentials, qwenServiceCredential,
} from './services.ts';

export interface QwenConfig extends DeepSeekRuntimeConfig {
  rootDir?: string;
  dataHome?: string;
  qwenHome?: string;
  qwenRuntimeHome?: string;
}

export interface QwenModel {
  id: string;
  authType: string;
  entry: Record<string, unknown>;
  createdAt?: string;
  nonChat?: boolean;
  nonChatReason?: string;
}

export interface QwenSnapshot {
  models: QwenModel[];
  fingerprint: string;
  envKeys: string[];
  automatic: boolean;
}

export const qwenConfig = (value: unknown): QwenConfig => isRecord(value) ? value : {};


/**
 * Имена доступа не могут менять загрузчик, команду или окружение хоста.
 * Такой же предикат применяется к настройкам, карточке и доставке ключей этапа.
 */
export function safeQwenEnvKey(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Z][A-Z0-9_]*$/.test(value)
    && value !== QWENCLOUD_QUOTA_TOKEN && value !== ALIBABA_QUOTA_TOKEN
    && !/^(?:PATH|HOME|SHELL|ENV|BASH_ENV|IFS|CDPATH|TMPDIR|USER|LOGNAME|PWD|OLDPWD)$/.test(value)
    && !/^(?:NODE_|LD_|DYLD_|GRIGDESK_|FACTORY_|QWEN_CODE_|NPM_)/i.test(value)
    && !/^(?:QWEN_HOME|QWEN_RUNTIME_DIR|QWEN_CONVERSATIONS_DIR)$/.test(value);
}

/**
 * Слои читаются по содержимому, без доверия к mtime; повреждение даёт явный отказ.
 * modelProviders заменяется целиком, как в native settings CLI, а ключи не копируются.
 */
export function readQwenSnapshot(
  value: unknown,
  automaticModels?: Record<string, unknown>[],
): QwenSnapshot {
  const config = qwenConfig(value);
  const home = config.qwenHome || process.env.GRIGDESK_QWEN_HOME || process.env.QWEN_HOME
    || path.join(os.homedir(), '.qwen');
  const files = [
    process.env.QWEN_CODE_SYSTEM_DEFAULTS_PATH || '/etc/qwen-code/system-defaults.json',
    path.join(home, 'settings.json'),
    path.join(config.rootDir || process.cwd(), '.qwen/settings.json'),
    process.env.QWEN_CODE_SYSTEM_SETTINGS_PATH || '/etc/qwen-code/settings.json',
  ];
  const inputs: unknown[] = [];
  let providers: Record<string, unknown> = {};
  let automatic = true;
  let preferredModel: string | undefined;
  let preferredAuthType: string | undefined;

  for (const file of files) {
    let text = '';

    try {
      text = readFileSync(file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
    }

    inputs.push([file, text]);

    if (!text) {
      continue;
    }

    const errors: ParseError[] = [];
    const layer: unknown = parse(text, errors, { allowTrailingComma: true });

    if (errors.length || !isRecord(layer)) {
      throw new Error('Qwen: повреждён JSON конфигурации моделей');
    }

    if (Object.hasOwn(layer, 'modelProviders')) {
      automatic = false;
      providers = isRecord(layer.modelProviders) ? layer.modelProviders : {};
    }

    if (isRecord(layer.model) && typeof layer.model.name === 'string') {
      preferredModel = layer.model.name;
    }

    const auth = isRecord(layer.security) && isRecord(layer.security.auth) ? layer.security.auth : {};

    if (typeof auth.selectedType === 'string') {
      preferredAuthType = auth.selectedType;
    }
  }

  const models: QwenModel[] = [];
  const envKeys = new Set(['DASHSCOPE_API_KEY']);

  if (automatic && automaticModels) {
    providers = { openai: automaticModels };
  }

  for (const [authType, entries] of Object.entries(providers)) {
    if (!Array.isArray(entries)) {
      continue;
    }

    for (const entry of entries) {
      if (!isRecord(entry) || typeof entry.id !== 'string' || !entry.id
        || !safeQwenEnvKey(entry.envKey)) {
        continue;
      }

      envKeys.add(entry.envKey);

      // Признаки каталога живут в снимке, но не попадают в settings CLI:
      // там остаются только маршрут, имя и заданные нами baseUrl/envKey.
      const { apiKey: _secret, createdAt, nonChat, nonChatReason, ...safe } = entry;
      const model: QwenModel = {
        id: `${entry.id}(${authType})`,
        authType,
        entry: safe,
        ...(typeof createdAt === 'string' && createdAt ? { createdAt } : {}),
        ...(nonChat === true ? {
          nonChat: true,
          nonChatReason: typeof nonChatReason === 'string' ? nonChatReason : '',
        } : {}),
      };

      if (!models.some((old) => old.id === model.id)) {
        models.push(model);
      }
    }
  }

  // Выбранный доступный маршрут CLI становится default-предпочтением раннера.
  // При одинаковом bare id тип авторизации сохраняет точный маршрут модели.
  const preferred = models.findIndex((model) => model.entry.id === preferredModel
    && (!preferredAuthType || model.authType === preferredAuthType));

  if (preferred > 0) {
    models.unshift(...models.splice(preferred, 1));
  }

  const fingerprint = createHash('sha256').update(JSON.stringify([
    inputs, automatic ? process.env[QWEN_SERVICE_ENV] || DEFAULT_QWEN_SERVICE : '',
    [...envKeys].map((key) => [key, process.env[key] || '']),
  ])).digest('hex');

  return {
    models,
    fingerprint,
    envKeys: [...envKeys],
    automatic,
  };
}

/**
 * Проекция credentials сохраняет динамические имена как данные интерфейса.
 * Ошибка конфигурации не скрывает возможность задать основной ключ через окно.
 */
export function qwenCredentials(config: unknown) {
  let names = ['DASHSCOPE_API_KEY'];
  let automatic = false;

  try {
    const snapshot = readQwenSnapshot(config);

    names = snapshot.envKeys;
    automatic = snapshot.automatic;
  } catch {
    // Повреждённый источник диагностируется каталогом, writer остаётся доступен.
  }

  return [...(automatic ? [qwenServiceCredential()] : []), ...names.map((env) => ({
    env,
    kind: 'secret',
    label: env === 'DASHSCOPE_API_KEY' ? 'Ключ API' : env,
    ...(env === 'DASHSCOPE_API_KEY' ? { hint: 'Ключ API сервиса модели.' } : {}),
  })), ...automatic ? qwenQuotaCredentials : []];
}
