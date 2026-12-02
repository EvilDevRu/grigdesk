import type { TrackerCatalog } from '../../../shared/trackers/contracts.ts';
import type { BoardTask } from './boardContracts.ts';

export interface ChatTaskChoice {
  task: string;
  title: string;
}

export interface ChatTaskBoard {
  id: string;
  name: string;
  logoUrl: string;
  options: ChatTaskChoice[];
}

/**
 * Селект и имя чата разрешают номер по одному снимку включённых досок.
 * Старый одиночный трекер использует весь свой снимок без фильтра по драйверу.
 */
export function chatTaskBoards(
  tasks: BoardTask[] = [], catalog: TrackerCatalog | null, defaultName: string,
): ChatTaskBoard[] {
  const optionOf = (task: BoardTask): ChatTaskChoice => ({
    task: String(task.id),
    title: String(task.title || '').trim(),
  });
  const enabled = catalog?.enabledIds;

  if (enabled) {
    return catalog.drivers
      .filter((driver) => enabled.includes(driver.id))
      .map((driver) => ({
        id: driver.id,
        name: driver.name,
        logoUrl: driver.logoUrl ?? '',
        options: tasks.filter((task) => task.driverId === driver.id
          || task.source?.startsWith(`${driver.id}@`)).map(optionOf),
      }));
  }

  const driver = catalog?.drivers.find((entry) => entry.id === catalog.externalId);

  return [{
    id: driver?.id ?? 'tracker',
    name: driver?.name ?? defaultName,
    logoUrl: driver?.logoUrl ?? '',
    options: tasks.map(optionOf),
  }];
}
