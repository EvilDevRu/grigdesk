import { realpath } from 'node:fs/promises';
import path from 'node:path';

import { validateWorkdirPath } from './workdir.ts';
import { dataPath } from '../../../../shared/runtime/dataHome.ts';

/**
 * Адаптеры используют одно описание настройки. Значение по умолчанию
 * передаётся явно, чтобы действующие профили сохраняли свои права.
 */
export function additionalWorkspaceWriteSetting(value = false) {
  return {
    id: 'writeAdditionalFolders',
    kind: 'toggle',
    value,
    label: 'Разрешить запись в дополнительные рабочие папки',
    hint: 'Действует на папки, подключённые к разговору. Вложения остаются доступны для чтения.',
  };
}

/**
 * Учитывает только сохранённое логическое значение.
 * Для чатов, созданных до настройки, действует прежнее значение адаптера.
 */
export function additionalWorkspaceWrite(
  settings?: { writeAdditionalFolders?: unknown } | null,
  fallback = false,
) {
  const value = settings?.writeAdditionalFolders;

  return typeof value === 'boolean' ? value : fallback;
}

/**
 * Сравнивает физические каталоги по границе сегмента.
 * Совпадение корней тоже считается нахождением внутри рабочей папки.
 */
export function withinWorkspace(root: string, directory: string) {
  const relative = path.relative(root, directory);

  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/**
 * Критичные корни папки данных GrigDesk: сама папка с .env (ключи), состояние
 * (prefs, cli-token), история чатов и home DSH с настройками runtime. Дополнительный
 * корень, содержащий любой из них, отдаёт агенту запись в данные приложения; потомки
 * вроде папки артефактов критичными не считаются и остаются допустимыми корнями.
 */
export function protectedWorkspaceRoots(config: {
  dataHome?: string;
  deepseekRuntimeHome?: string;
}): string[] {
  const home = config.dataHome;

  if (!home) {
    return [];
  }

  return [
    home,
    dataPath(home, 'state'),
    dataPath(home, 'chats'),
    ...(config.deepseekRuntimeHome ? [config.deepseekRuntimeHome] : []),
  ];
}

/**
 * Выдаёт только физические каталоги текущего хода. Дополнительный корень
 * не может дать запись в хранилище вложений, прямо под ним или в критичные
 * каталоги папки данных — по образцу границы песочницы Qwen.
 */
export async function resolveAdditionalWritableRoots(
  cwd: string,
  directories: readonly string[],
  attachmentsDir?: string,
  protectedRoots: readonly string[] = [],
) {
  const attachmentRoot = attachmentsDir && await realpath(attachmentsDir).catch((error) => {
    if (error.code !== 'ENOENT') {
      throw error;
    }

    return path.resolve(attachmentsDir);
  });
  // Служебные каталоги сверяются по физическим путям: симлинк не обходит границу.
  const guards = await Promise.all(protectedRoots.map((root) => realpath(root)
    .catch(() => path.resolve(root))));
  const roots = await Promise.all(directories
    .filter((directory) => directory !== attachmentsDir)
    .map((directory) => validateWorkdirPath(directory)));

  return [...new Set(roots)].filter((root) => !withinWorkspace(cwd, root)
    && (!attachmentRoot
      || (!withinWorkspace(root, attachmentRoot) && !withinWorkspace(attachmentRoot, root)))
    && !guards.some((guard) => withinWorkspace(root, guard)));
}
