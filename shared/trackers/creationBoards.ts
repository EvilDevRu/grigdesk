import type { TrackerCatalog, TrackerDescriptor } from './contracts.ts';

/**
 * Форма новой задачи и «Входящие» предлагают только доступные для записи доски.
 * У прежнего каталога единственное включённое подключение задано через externalId.
 */
export function creationBoards(catalog?: TrackerCatalog | null): TrackerDescriptor[] {
  const enabled = catalog?.enabledIds ?? (catalog?.externalId ? [catalog.externalId] : []);

  return catalog?.drivers.filter((driver) => enabled.includes(driver.id)
    && driver.status === 'active' && driver.configured && driver.capabilities.create) ?? [];
}
