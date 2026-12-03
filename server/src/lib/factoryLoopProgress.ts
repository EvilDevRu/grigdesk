import type { GraphLoopProgress } from '../../../shared/pipeline/factoryGraphContracts.ts';
import { readFactoryStageEventsNewestFirst, type StageEventAuthority } from './factoryAttemptLedger.ts';

/**
 * Круг и этап задаёт последняя проведённая передача. Остановка сохраняет актуальный
 * потолок, но предложенный в ней новый этап станет действующим только после продолжения.
 */
export async function readLoopProgress(
  controlDir: string,
  attempt: StageEventAuthority,
): Promise<GraphLoopProgress | null> {
  if (!attempt.stageIdentity) {
    return null;
  }

  let maxRounds: number | null = null;

  for await (const { kind, loop } of readFactoryStageEventsNewestFirst(controlDir, attempt)) {
    if (!loop) {
      continue;
    }

    if (!Number.isSafeInteger(loop.maxRounds) || loop.maxRounds < 1 || loop.maxRounds > 300) {
      return null;
    }

    maxRounds ??= loop.maxRounds;

    if (kind !== 'commit' && kind !== 'loop-continue') {
      continue;
    }

    const { roundsAfter: round, stage } = loop;

    if (!Number.isSafeInteger(round) || round < 1 || round > loop.maxRounds
      || !Number.isSafeInteger(stage) || stage < 1 || stage > round) {
      return null;
    }

    return {
      round,
      stage,
      maxRounds,
    };
  }

  return {
    round: 0,
    stage: null,
    maxRounds,
  };
}
