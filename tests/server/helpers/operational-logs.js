/**
 * Перехватывает только служебные события нужного модуля. Остальной stderr
 * остаётся доступен сторожу памяти и раннеру тестов.
 */
export function captureOperationalEvents(t, prefix) {
  const events = [];
  const write = process.stderr.write;

  t.mock.method(process.stderr, 'write', function capture(chunk, ...args) {
    if (typeof chunk === 'string' && chunk.startsWith('{"level":') && chunk.includes(`"event":"${prefix}`)) {
      events.push(JSON.parse(chunk));

      return true;
    }

    return write.call(this, chunk, ...args);
  });

  return events;
}
