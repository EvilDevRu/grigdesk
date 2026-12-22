import { computed } from 'vue';

import { formatNumber } from '../../../../shared/i18n/formats.ts';
import { t, uiLocale } from '../../ui.ts';

const reasons = computed<Record<string, string>>(() => ({
  'unknown-project': t('core.storeUnknownProject'),
  'invalid-selection': t('core.storeInvalidSelection'),
  'confirm-loss': t('core.storeConfirmLoss'),
  'stale-limits': t('core.storeLimitsConflict'),
  'budget-unavailable': t('core.storeNoCapacity'),
  'invalid-limits': t('core.storeInvalidLimits'),
  'review-limit': t('core.storeTooLarge'),
  busy: t('core.storageReason_busy'),
  'stale-preview': t('core.storageReason_stale-preview'),
  'unsafe-root': t('core.storageReason_unsafe-root'),
  changed: t('core.storageReason_changed'),
  active: t('core.storageReason_active'),
  unfinished: t('core.storageReason_unfinished'),
  young: t('core.storageReason_young'),
  pinned: t('core.storageReason_pinned'),
  locked: t('core.storageReason_locked'),
  'lock-unknown': t('core.storageReason_lock-unknown'),
  disappeared: t('core.storageReason_disappeared'),
  preserved: t('core.storageReason_preserved'),
  unregistered: t('core.storageReason_unregistered'),
  current: t('core.storageReason_current'),
  'protected-cache': t('core.storageReason_protected-cache'),
  'protected-media': t('core.storageReason_protected-media'),
  'keep-latest': t('core.storageReason_keep-latest'),
  symlink: t('core.storageReason_symlink'),
  'not-directory': t('core.storageReason_not-directory'),
  mount: t('core.storageReason_mount'),
  'io-error': t('core.storageReason_io-error'),
  partial: t('core.storageReason_partial'),
  'unknown-outcome': t('core.storageReason_unknown-outcome'),
}));

export const number = (value: number) => formatNumber(value, uiLocale);
export const time = (value: number) => new Date(value).toLocaleString(uiLocale.value);
const sizeLabels = [
  (size: string) => t('core.storageSize_B', { size }),
  (size: string) => t('core.storageSize_KiB', { size }),
  (size: string) => t('core.storageSize_MiB', { size }),
  (size: string) => t('core.storageSize_GiB', { size }),
  (size: string) => t('core.storageSize_TiB', { size }),
] as const;

/**
 * Размеры приходят целыми байтами и переводятся в читаемые единицы только
 * на экране. Неизмеренная ветка остаётся прочерком.
 */
export function size(bytes: number | null): string {
  if (bytes === null) {
    return '—';
  }

  const unit = Math.min(sizeLabels.length - 1, Math.floor(Math.log(Math.max(1, bytes)) / Math.log(1024)));
  const label = sizeLabels[unit] ?? sizeLabels[0];

  return label(formatNumber(bytes / 1024 ** unit, uiLocale, { maximumFractionDigits: 1 }));
}

/**
 * Незнакомая причина при обновлении сервера получает общее описание.
 * Имена файлов и тексты ошибок никогда не используются как ключи.
 */
export function reasonText(code: string) {
  const label = reasons.value[code];

  return label ?? t('core.storageRequestFailed');
}
