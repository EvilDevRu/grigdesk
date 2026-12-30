import fs from 'node:fs';
import path from 'node:path';

export interface DeepSeekNpmBinding {
  binary: string;
  packageRoot: string;
  kind?: 'windows-release';
}

interface DeepSeekDeliveryConfig {
  deepseekBin?: string;
  deepseekBinOverride?: string;
  deepseekNpmBinding?: DeepSeekNpmBinding | null;
}

/**
 * Привязка из .env фиксирует путь ELF и npm-каталог, который обслуживает карточка.
 * Явный путь пользователя может заменить привязку, не меняя установленный пакет.
 */
export function readDeepSeekNpmBinding(value?: string): DeepSeekNpmBinding | null {
  try {
    const { binary, packageRoot, kind } = JSON.parse(Buffer.from(value ?? '', 'base64url').toString('utf8'));

    if (typeof binary === 'string' && path.isAbsolute(binary)
      && typeof packageRoot === 'string' && path.isAbsolute(packageRoot)
      && typeof kind === 'undefined' && packageRoot.endsWith('/lib/node_modules/@grigdesk/dsh')) {
      return { binary, packageRoot };
    }

    if (kind === 'windows-release' && process.platform === 'win32'
      && typeof binary === 'string' && path.isAbsolute(binary)
      && typeof packageRoot === 'string' && path.isAbsolute(packageRoot)
      && path.basename(packageRoot) === 'deepseek-windows'
      && isWindowsHarnessPath(packageRoot, binary)) {
      return {
        binary,
        packageRoot,
        kind,
      };
    }
  } catch {
    // Повреждённая привязка оставляет явный путь внешней копии.
  }

  return null;
}

/**
 * Управляемый Windows-файл живёт непосредственно в каталоге поколения.
 * Привязка не может дать удалению путь за пределы ожидаемого дерева.
 */
export function isWindowsHarnessPath(root: string, binary: string): boolean {
  const relative = path.relative(root, binary).split(path.sep);

  return relative.length === 2 && /^generation-[a-zA-Z0-9]+$/u.test(relative[0]!)
    && relative[1] === 'deepseek.exe';
}

/**
 * Готовая npm-привязка остаётся управляемой, пока пользователь выбирает тот же ELF.
 * Отдельный путь сохраняет внешний статус до подтверждённого перехода из карточки.
 */
export function canManageDeepSeekBinary(config: DeepSeekDeliveryConfig): boolean {
  const selected = selectedDeepSeekBinary(config);

  return !selected || selected === config.deepseekNpmBinding?.binary;
}

/**
 * Все адаптеры и Factory используют абсолютный путь из одного выбора.
 * Пустое значение передаётся resolver для штатной диагностики отсутствия.
 */
export function selectedDeepSeekBinary(config: DeepSeekDeliveryConfig): string {
  return config.deepseekBinOverride || config.deepseekBin || config.deepseekNpmBinding?.binary || '';
}

/**
 * Прежний установщик оставлял квитанцию рядом с принадлежащим владельцу ELF.
 * Для перехода достаточно наличия двух обычных файлов, квитанцию не открываем.
 * Его же маркер `<ELF>.disable-fallback` означал осознанное удаление комплектной
 * копии: такая копия внешней не становится.
 */
export function findLegacyDeepSeekBinary(dataHome: string, installationBin: string): string | undefined {
  const candidates = [
    path.join(dataHome, 'runtimes/deepseek/bin/deepseek'),
    path.join(installationBin, 'deepseek'),
  ];
  const uid = process.getuid?.();
  const owned = (file: string) => ownedFile(file, uid);

  return candidates.find((binary) => !owned(`${binary}.disable-fallback`)
    && [binary, `${binary}.grigdesk-deepseek.json`].every(owned));
}

/**
 * Признак принадлежности установщику — только обычный файл владельца: ссылка
 * и каталог чужого владельца внешней копией не считаются.
 */
function ownedFile(file: string, uid: number | undefined): boolean {
  try {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });

    return Boolean(stat?.isFile() && stat.uid === uid);
  } catch {
    return false;
  }
}

/**
 * Контракт исходников требует автономный Harness с проверяемыми метаданными.
 * Повреждённый контракт прерывает загрузку серверной конфигурации.
 */
export function deepSeekDistributionMode(file: string): 'binary' {
  const contract = JSON.parse(fs.readFileSync(file, 'utf8'));

  if (contract.format !== 1 || contract.publishContract !== 2 || contract.mode !== 'binary') {
    throw new Error('Повреждён контракт поставки DeepSeek');
  }

  return contract.mode;
}
