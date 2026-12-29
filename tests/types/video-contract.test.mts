import type { MediaJob, MediaPlanTask } from '../../shared/media/mediaContracts.ts';
import { parseMediaJob } from '../../shared/media/mediaContracts.ts';

type IsUnchecked<Value> = 0 extends (1 & Value) ? true : false;
type Checked<Value extends false> = Value;

export type JobIsChecked = Checked<IsUnchecked<MediaJob>>;
export type TaskIsChecked = Checked<IsUnchecked<MediaPlanTask>>;

/**
 * Примеры запускает только компилятор. Черновик задачи собран моделью по чужой речи,
 * и непроверенный ответ не имеет права доехать до сеанса разбора молча.
 */
function checkContracts(input: unknown): void {
  // @ts-expect-error Непроверенный JSON не является состоянием разбора.
  const unchecked: MediaJob = input;
  // @ts-expect-error Состояние разбора ограничено объявленным перечислением.
  const status: MediaJob['status'] = 'queued';

  const job = parseMediaJob(input);

  // @ts-expect-error Результат появляется только у законченного разбора.
  job.result.transcript.segments.length.toFixed();

  void [unchecked, status];
}

void checkContracts;
