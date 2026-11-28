import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

import { runtimeInstallationBin, runtimeKind } from '../runtimePaths.ts';

interface DeepSeekDeliveryConfig {
  deepseekBin?: string;
  deepseekBinOverride?: string;
  deepseekManagedBin?: string;
  deepseekRuntimeMode?: string;
  rootDir?: string;
  installationBin?: string;
}

/**
 * Способ доставки определяется серверной конфигурацией без проверки файлов.
 * Явный override также требует metadata автономной поставки.
 */
export function usesDeepSeekBinary(_config: DeepSeekDeliveryConfig): boolean {
  return true;
}

/**
 * Маркер лежит рядом с управляемым бинарником и переживает обновление GrigDesk.
 * Он запрещает возврат к прежнему файлу из комплекта после удаления программы.
 */
export function deepSeekFallbackMarker(target: string): string {
  return `${target}.disable-fallback`;
}

/**
 * Выбор через карточку действует только для текущего внешнего пути.
 * Имя пустого маркера связывает выбор с ним, не сохраняя сам путь в файле.
 */
export function deepSeekSelectionMarker(target: string, override: string): string {
  const key = createHash('sha256').update(override).digest('hex');

  return `${target}.managed-${key}`;
}

/**
 * Путь команды из установки остаётся запасным для выпусков с Harness в комплекте.
 * В исходниках явный корень checkout позволяет изолировать установку.
 */
function installationDeepSeekBinary(config: DeepSeekDeliveryConfig): string {
  const sourceBin = runtimeKind() === 'source' && config.rootDir && path.isAbsolute(config.rootDir)
    ? path.join(config.rootDir, 'bin') : undefined;
  const bin = config.installationBin ?? sourceBin ?? runtimeInstallationBin();

  return path.join(bin, 'deepseek');
}

/**
 * Установка и удаление используют один путь, заданный видом поставки GrigDesk.
 * Произвольный override никогда не становится целью установщика.
 */
export function deepSeekTarget(config: DeepSeekDeliveryConfig): string {
  return config.deepseekManagedBin ?? installationDeepSeekBinary(config);
}

/**
 * Управление доступно штатному пути или после записанного перехода на него.
 * При недоступном маркере сохраняем явный внешний путь.
 */
export function canManageDeepSeekBinary(config: DeepSeekDeliveryConfig): boolean {
  const override = config.deepseekBinOverride;
  const target = deepSeekTarget(config);

  if (!override || override === target) {
    return true;
  }

  try {
    const stat = fs.lstatSync(deepSeekSelectionMarker(target, override), { throwIfNoEntry: false });
    const uid = process.getuid?.();

    return Boolean(stat?.isFile() && (uid === undefined || (stat.uid === uid && (stat.mode & 0o077) === 0)));
  } catch {
    return false;
  }
}

/**
 * Явный override действует до подтверждённого перехода из карточки.
 * Прежний путь остаётся доступным для существующих установок. Пробы выполняет resolver.
 */
export function selectedDeepSeekBinary(config: DeepSeekDeliveryConfig): string {
  const managed = config.deepseekManagedBin;

  if (config.deepseekBinOverride) {
    return canManageDeepSeekBinary(config) ? deepSeekTarget(config) : config.deepseekBinOverride;
  }

  if (managed && (fs.lstatSync(managed, { throwIfNoEntry: false })
    || fs.lstatSync(deepSeekFallbackMarker(managed), { throwIfNoEntry: false })?.isFile())) {
    return managed;
  }

  return config.deepseekBin || installationDeepSeekBinary(config);
}

/**
 * Единственный способ доставки объявлен marker независимого бинарного пакета.
 * Повреждённый marker не разрешает fallback на stock CLI или исходники Harness.
 */
export function deepSeekDistributionMode(file: string): 'binary' {
  const contract = JSON.parse(fs.readFileSync(file, 'utf8'));

  if (contract.format !== 1 || contract.publishContract !== 2
      || contract.mode !== 'binary') {
    throw new Error('Повреждён контракт поставки DeepSeek');
  }

  return contract.mode;
}
