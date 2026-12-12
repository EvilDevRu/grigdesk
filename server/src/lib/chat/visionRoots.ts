import type { VisionRoots } from '../executors/work-tools/vision.ts';

interface VisionArtifactRuns {
  roots(chatKey: string): Promise<ReadonlyArray<{ path: string }>>;
}

export interface ChatVisionRootsInput {
  artifactRuns: VisionArtifactRuns | null;
  chatId: string;
  cwd: string | null;
  extraDirs?: readonly string[];
  attachmentsDir?: string;
  executorImageRoots?: readonly string[];
}

/**
 * Корни vision-инструмента собираются из рабочей области этого разговора.
 * Собственные артефакты запусков приходят отдельным списком: общая папка
 * артефактов принадлежит всем разговорам и сама по себе права чтения не даёт.
 */
export async function chatVisionRoots({
  artifactRuns,
  chatId,
  cwd,
  extraDirs = [],
  attachmentsDir,
  executorImageRoots = [],
}: ChatVisionRootsInput): Promise<VisionRoots> {
  const managed = artifactRuns ? await artifactRuns.roots(chatId) : [];
  const imageRoots = [attachmentsDir, ...executorImageRoots]
    .filter((root): root is string => typeof root === 'string' && root.length > 0);

  return {
    cwd,
    extraDirs: [...extraDirs],
    imageRoots,
    fixedImageRoots: managed.map((root) => root.path),
  };
}
