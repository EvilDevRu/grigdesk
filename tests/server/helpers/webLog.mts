import { WEB_LOG_EVENTS } from '../../../shared/web-log/webLogContracts.ts';
import type {
  WebLogData, WebLogEntry, WebLogEvent, WebLogFlatEntry,
} from '../../../shared/web-log/webLogContracts.ts';

/**
 * Данные тестового сообщения поступают на сервер без предварительной очистки.
 * Так проверка обнаружит утечку исходного адреса или лишних полей в журнал.
 */
export function webLogEntry<E extends WebLogEvent>(
  ev: E,
  data: WebLogData[E],
  fields: Partial<Pick<WebLogFlatEntry, 'page' | 'route' | 'seq' | 't'>> = {},
): WebLogFlatEntry {
  return {
    v: 1,
    t: '2026-09-23T00:00:00.000Z',
    seq: 1,
    page: 'page-aaaaaaaaaaaaaaaa',
    tab: 'tab-bbbbbbbbbbbbbbbb',
    ver: 'dev',
    boot: null,
    route: '/chats',
    vis: 'visible',
    ...fields,
    ev,
    lvl: WEB_LOG_EVENTS[ev],
    data,
  };
}

/**
 * Вложенная запись нужна для проверки раскрытия пометки и политики детализации.
 * Обе записи принадлежат одной странице, их порядок задаёт номер в журнале.
 */
export function webLogMark(previous: WebLogFlatEntry): WebLogEntry {
  const { t, page, seq } = previous;

  return {
    ...webLogEntry('mark', { text: 'Сбой' }, {
      t,
      page,
      seq: seq + 1,
    }),
    dump: {
      entries: [previous],
      omitted: 0,
      from: t,
      to: t,
    },
  };
}
