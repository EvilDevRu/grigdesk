import path from 'node:path';

export const MONTH = /^\d{4}-\d{2}$/;

/**
 * Признак переключения располагается вне каталога БД. Потеря этого
 * каталога после активации не превращается в создание пустого архива.
 */
export function storagePaths(root: string) {
  const dir = path.join(root, '.history-v2');

  return {
    dir,
    file: path.join(dir, 'history.sqlite'),
    active: path.join(root, '.history-active'),
    originals: path.join(dir, 'legacy'),
    spool: path.join(dir, 'responses'),
  };
}
