import type { ArbiterConversation, AutomaticReview } from '../../../shared/pipeline/arbiterConversation.ts';

/**
 * Старая отметка automatic говорит лишь о том, кто начал разбор. Право принять
 * решение выдаётся на новый ход отдельно, а прежнее предложение не исполняется.
 * Один и тот же критерий нужен в сводке задачи и при повторной проверке под допуском.
 */
export function nextAutomaticReview(doc: ArbiterConversation): AutomaticReview | undefined {
  const { operations, state } = doc;
  const last = operations.at(-1);

  if (!doc.automatic || doc.identity.stop === 'gate' || operations[0]?.kind !== 'start' || !last
    || (state !== 'awaiting_user' && state !== 'interrupted')) {
    return;
  }

  // В прежнем авторазборе человек мог запросить предложенную диагностику.
  // Свободная реплика, ручной перезапуск, отмена или попытка записи закрывают этот путь.
  const takenOver = operations.some((row, index) =>
    (row.kind !== 'start' && row.kind !== 'diagnose')
    || (index > 0 && row.kind === 'start' && !row.autoReview)
    || (row.outcome !== 'completed' && !(row.outcome === 'failed' && row.error === 'bad_model_reply')));

  const diagnoses = new Set(operations.filter((row) => row.kind === 'diagnose').map((row) => row.id));
  const humanInput = doc.messages.some((row) =>
    row.author === 'human' && (!row.turnId || !diagnoses.has(row.turnId)));

  if (takenOver || humanInput) {
    return;
  }

  // Формат ответа и чтение дополнительных фактов решают разные задачи.
  // Даём по одному ходу каждого вида, сохраняя израсходованные ходы при рестарте.
  const reviews = new Set(operations.map((row) => row.autoReview).filter(Boolean));

  if (reviews.size && !last.autoReview) {
    return;
  }

  if (state === 'interrupted') {
    return last.error === 'bad_model_reply' && !reviews.has('repair') ? 'repair' : undefined;
  }

  if (!reviews.size) {
    return 'decision';
  }

  const choices = doc.result?.proposals.filter((row) => row.recommended);

  return !reviews.has('diagnosis') && choices?.length === 1 && choices[0]?.kind === 'diagnose'
    ? 'diagnosis' : undefined;
}
