import type {
  SandboxEntry,
  SandboxJob,
  SandboxOverview,
} from '../../shared/plugins/sandboxes/sandboxContracts.ts';

type IsUnchecked<Value> = 0 extends (1 & Value) ? true : false;
type Checked<Value extends false> = Value;

export type EntryIsChecked = Checked<IsUnchecked<SandboxEntry>>;

/**
 * Эти примеры выполняет только компилятор. Каждое ожидаемое нарушение обязано
 * остаться ошибкой: ослабление контракта сломает обязательный typecheck.
 */
function checkContracts(
  input: unknown,
  overview: SandboxOverview,
  entry: SandboxEntry,
  job: SandboxJob,
): void {
  // @ts-expect-error Непроверенный JSON нельзя класть в состояние раздела.
  const unchecked: SandboxOverview = input;
  // @ts-expect-error Владелец стенда ограничен контрактом.
  const owner: SandboxEntry['owner'] = 'unknown';
  // @ts-expect-error Порт может быть не выдан, пока стенд поднимается.
  entry.fePort.toFixed();
  // @ts-expect-error Отдельная проверка FE отсутствует в ответах старого сервера.
  entry.feAlive.valueOf();
  // @ts-expect-error Список стендов бывает пустым.
  overview.sandboxes[0].task.toUpperCase();

  if (job.state === 'running') {
    job.label.toUpperCase();
    // @ts-expect-error Незавершённое задание не имеет времени завершения.
    job.finishedAt.toUpperCase();
  }

  void unchecked;
  void owner;
}

void checkContracts;
