import { computed } from 'vue';

import type { ProjectSummary } from '../../../shared/runtime/projectsContracts.ts';
import { t } from '../services/locale.ts';

export type ConnectionProject = Pick<ProjectSummary, 'id' | 'title' | 'icon' | 'archivedAt'>;
export interface ConnectionProjectIdentity {
  avatar: Pick<ConnectionProject, 'id' | 'title' | 'icon'>;
  label: string;
}

/**
 * Архивный каталог нужен для подписей сохранённых подключений.
 * При создании доступны только действующие проекты, а старые связи читаются по ключу.
 */
export function useConnectionProjects(readProjects: () => readonly ConnectionProject[]) {
  const byId = computed(() => new Map(readProjects().map((project) => [project.id, project])));
  const projectOptions = computed(() => readProjects().filter((project) => !project.archivedAt));
  const ambiguousTitles = computed(() => {
    const seen = new Set<string>();
    const duplicates = new Set<string>();

    for (const project of byId.value.values()) {
      const title = project.title || project.id;

      if (seen.has(title)) {
        duplicates.add(title);
      }

      seen.add(title);
    }

    return duplicates;
  });

  function projectIdentity(id: string): ConnectionProjectIdentity {
    const project = byId.value.get(id);
    const title = project?.title || id || t('core.routeNeUkazan');

    return {
      avatar: {
        id,
        title,
        icon: project?.icon,
      },
      label: project && ambiguousTitles.value.has(title) ? `${id} · ${title}` : title,
    };
  }

  return { projectIdentity, projectOptions };
}
