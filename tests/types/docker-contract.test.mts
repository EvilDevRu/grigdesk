import type {
  DockerActionResult,
  DockerContainer,
  DockerContainerAction,
  DockerHealth,
  DockerLogMessage,
  DockerOverview,
  DockerPruneItem,
  DockerStatsMessage,
} from '../../shared/plugins/docker/dockerContracts.ts';

type IsUnchecked<Value> = 0 extends (1 & Value) ? true : false;
type Checked<Value extends false> = Value;

export type ContainerIsChecked = Checked<IsUnchecked<DockerContainer>>;

/**
 * Эти примеры выполняет только компилятор. Каждое ожидаемое нарушение должно
 * оставаться ошибкой: ослабление контракта сломает обязательный typecheck.
 */
function checkContracts(
  input: unknown,
  overview: DockerOverview,
  health: DockerHealth,
  log: DockerLogMessage,
  stats: DockerStatsMessage,
  result: DockerActionResult,
  prune: DockerPruneItem,
): void {
  // @ts-expect-error Непроверенный JSON нельзя передавать в состояние обзора.
  const unchecked: DockerOverview = input;
  // @ts-expect-error Размер памяти не является строкой для отображения.
  const memory: number = '12 МБ';
  // @ts-expect-error Действие ограничено контрактом Docker.
  const action: DockerContainerAction = 'destroy';
  // @ts-expect-error Контейнер может быть без compose-проекта, а список — пустым.
  overview.containers[0].compose.project.toLowerCase();

  if (!health.available) {
    health.message.toLowerCase();
    // @ts-expect-error При недоступном демоне версия неизвестна.
    health.version.toLowerCase();
  }

  if (log.t === 'log') {
    log.lines.forEach((line) => line.text.toLowerCase());
  } else {
    // @ts-expect-error Сообщение конца потока или ошибки не содержит строк лога.
    log.lines.map(String);
  }

  if (stats.t === 'stats') {
    // @ts-expect-error Отдельный контейнер может отсутствовать в срезе статистики.
    stats.items.missing.cpuPercent.toFixed(1);
  }

  if (!result.ok) {
    result.message.toLowerCase();
  } else {
    // @ts-expect-error Успешное действие не содержит сообщения об ошибке.
    result.message.toLowerCase();
  }

  if ('error' in prune) {
    prune.error.toLowerCase();
  }

  void [unchecked, memory, action];
}

void checkContracts;
