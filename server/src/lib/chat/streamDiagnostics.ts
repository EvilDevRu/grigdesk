export interface StreamDiagnostics {
  stream: 'session' | 'subagent' | 'events';
  streamFailure: 'ws_close' | 'ws_error' | 'invalid_frame' | 'stream_error' | 'stream_end';
  wsCloseCode?: number;
  lastPingAgoMs?: number;
  maxPingGapMs?: number;
}

// Сопоставление по объекту исключает подстановку полей журнала из ответа исполнителя.
// Никакие данные диагностики не попадают в сериализацию ошибки или в правила повторов.
const diagnostics = new WeakMap<Error, StreamDiagnostics>();

/**
 * Транспорт помечает исходное исключение до передачи владельцу хода.
 * Код и текст ошибки остаются прежними, в журнал идут только технические признаки.
 */
export function markStreamFailure(error: Error, fields: StreamDiagnostics): void {
  diagnostics.set(error, fields);
}

/**
 * Обёртки адаптера и остановки процесса могут скрыть исходную ошибку в cause.
 * Ограничиваем глубину и не читаем произвольные поля или текст исключения.
 */
export function streamDiagnostics(error: unknown): StreamDiagnostics | undefined {
  for (let depth = 0; depth < 4 && error instanceof Error; depth += 1) {
    const fields = diagnostics.get(error);

    if (fields) {
      return fields;
    }

    error = Object.getOwnPropertyDescriptor(error, 'cause')?.value;
  }

  return undefined;
}
