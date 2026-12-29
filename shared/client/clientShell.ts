import { translator } from '../i18n/catalogs.ts';
import { isRecord } from '../lib/objects.ts';

export type ConnectionStatus = 'none' | 'connecting' | 'online' | 'offline' | 'locked'
  | 'unpaired' | 'revoked' | 'identityMismatch' | 'incompatible';

export interface ApiVersion {
  major: number;
  minor: number;
}

export interface MachineProfile {
  id: string;
  name: string;
  kind: 'local' | 'remote';
  address: string;
  status: ConnectionStatus;
}

export interface AppLockState {
  enabled: boolean;
  delaySeconds: number;
  locked: boolean;
}

/**
 * Блок приложения читается только в полной форме: неверные типы и пороги не становятся разрешением.
 * Старые оболочки без блока и повреждённые значения выглядят как отсутствие настройки.
 */
export function isAppLockState(value: unknown): value is AppLockState {
  return isRecord(value) && typeof value.enabled === 'boolean'
    && (value.delaySeconds === 0 || value.delaySeconds === 60 || value.delaySeconds === 300)
    && typeof value.locked === 'boolean';
}

export interface BackgroundLinkState {
  enabled: boolean;
}

/**
 * Блок фоновой связи читается только в полной форме: чужой тип и лишние поля не становятся настройкой.
 * Старые оболочки без блока выглядят как отсутствие нативного сервиса.
 */
export function isBackgroundLinkState(value: unknown): value is BackgroundLinkState {
  return isRecord(value) && Object.keys(value).length === 1 && typeof value.enabled === 'boolean';
}

export interface ShellState {
  appLock?: AppLockState;
  backgroundLink?: BackgroundLinkState;
  locale?: { preference: string; systemLanguage: string };
  rev: number;
  status: ConnectionStatus;
  detail: string | {
    code?: string;
    message?: string;
    retryAt?: number;
  } | null;
  profile: MachineProfile | null;
  profiles: MachineProfile[];
  localAvailable: boolean;
  serverApi: ApiVersion | null;
  appApi: ApiVersion;
  capabilities: ('scan' | 'save' | 'unlock' | 'routeUpdate' | 'notify' | 'widget')[];
}

export const CONNECTION_TEXT: Record<ConnectionStatus, string> = {
  none: 'Машина не выбрана',
  connecting: 'Подключение…',
  online: 'в сети',
  offline: 'нет связи',
  locked: 'нужно разблокировать',
  unpaired: 'нужна привязка',
  revoked: 'устройство отозвано',
  identityMismatch: 'сертификат машины изменился',
  incompatible: 'нужно обновление',
};

/**
 * Коды состояния переводятся отдельно от сохранённых имён и серверных причин.
 * Прежние вызовы без локали сохраняют точные русские подписи протокола UI.
 */
export function connectionStatusText(status: ConnectionStatus, locale = 'ru'): string {
  return translator.t(locale, `core.connection.${status}`, {}, CONNECTION_TEXT[status]);
}

/**
 * Заводское имя локального профиля принадлежит приложению, а удалённые имена — человеку.
 * Проекция не переписывает настройки профиля и не меняет его идентификатор.
 */
export function machineProfileName(profile: MachineProfile, locale = 'ru'): string {
  return profile.kind === 'local' && profile.name === 'Этот компьютер'
    ? translator.t(locale, 'core.thisComputer') : profile.name;
}

/**
 * Причина отображается без привязки к способу транспорта оболочки.
 * Старые строковые детали и новые структурированные причины читаются одинаково.
 */
export function connectionDetailText(detail: ShellState['detail'], locale = 'ru'): string {
  if (typeof detail === 'string') {
    return detail;
  }

  const code = detail?.code;

  return code && CLIENT_FAILURES.has(code)
    ? translator.t(locale, `native.${code}`) : detail?.message ?? '';
}

const CLIENT_FAILURES = new Set([
  'offline',
  'unpaired',
  'device_unknown',
  'device_scope_forbidden',
  'relay_upgrade_required',
  'relay_pin_mismatch',
  'relay_unauthorized',
  'identityMismatch',
  'invalid_pairing',
  'unsupported_address',
  'server_upgrade_required',
  'client_upgrade_required',
  'pair_code_invalid',
  'pair_locked',
  'device_revoked',
  'locked',
  'disconnected',
  'retry_wait',
  'identity_unavailable',
]);
