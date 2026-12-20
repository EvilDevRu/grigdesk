import { isPlainRecord } from '../lib/objects.ts';

export type BrowserTarget = 'legacy' | 'grigdesk' | 'server';

export interface ServerTabInfo {
  tabId: string;
  kind: 'chat' | 'task';
  key: string;
  origin: string;
  pageEpoch: number;
  grantEpoch: number;
  paused: boolean;
  busy: boolean;
}

export interface ServerBrowserStatus {
  target: BrowserTarget;
  tabs: ServerTabInfo[];
}

export interface ServerTabFrame {
  tab: ServerTabInfo;
  frameId: string;
  data: string;
}

/**
 * Потерянная настройка оставляет прежнее поведение. Режим сервера
 * требует явно записанного значения, список целей закрытый.
 */
export function isBrowserTarget(value: unknown): value is BrowserTarget {
  return value === 'legacy' || value === 'grigdesk' || value === 'server';
}

export type HumanInput =
  | {
      action: 'click';
      x: number;
      y: number;
    }
  | { action: 'scroll'; deltaY: number }
  | { action: 'type'; text: string }
  | { action: 'key'; key: string };

export type ServerTabCommand = { tabId: string } & (
  | { action: 'frame' }
  | {
      action: 'pause' | 'resume' | 'close';
      grantEpoch: number;
      pageEpoch: number;
    }
  | (HumanInput & { frameId: string })
);

const keys = new Set(['Enter', 'Tab', 'Backspace', 'Escape', 'ArrowUp', 'ArrowDown', 'Control+a']);
const token = /^[a-zA-Z0-9_-]{1,160}$/u;

/**
 * Команды просмотра, смены прав и ввода имеют непересекающиеся поля.
 * Координаты относятся к показанному изображению без полей по его краям.
 */
export function parseServerTabCommand(value: unknown): ServerTabCommand {
  if (!isPlainRecord(value) || typeof value.tabId !== 'string' || !token.test(value.tabId)) {
    throw new Error('browser_request_invalid');
  }

  const { action, tabId, pageEpoch, grantEpoch, frameId, x, y, text, key, deltaY } = value;
  const count = Object.keys(value).length;

  if (action === 'frame' && count === 2) {
    return { action, tabId };
  }

  if ((action === 'pause' || action === 'resume' || action === 'close') && count === 4
    && Number.isSafeInteger(pageEpoch) && Number.isSafeInteger(grantEpoch)
    && Number(pageEpoch) >= 1 && Number(grantEpoch) >= 1) {
    return {
      action,
      tabId,
      pageEpoch: Number(pageEpoch),
      grantEpoch: Number(grantEpoch),
    };
  }

  if (typeof frameId !== 'string' || !token.test(frameId)) {
    throw new Error('browser_request_invalid');
  }

  if (action === 'click' && count === 5 && typeof x === 'number' && typeof y === 'number'
    && x >= 0 && x < 1 && y >= 0 && y < 1) {
    return {
      action,
      tabId,
      frameId,
      x,
      y,
    };
  }

  if (action === 'scroll' && count === 4 && typeof deltaY === 'number' && Math.abs(deltaY) <= 2000) {
    return {
      action,
      tabId,
      frameId,
      deltaY,
    };
  }

  if (action === 'type' && count === 4 && typeof text === 'string' && text.length <= 10000) {
    return {
      action,
      tabId,
      frameId,
      text,
    };
  }

  if (action === 'key' && count === 4 && typeof key === 'string' && keys.has(key)) {
    return {
      action,
      tabId,
      frameId,
      key,
    };
  }

  throw new Error('browser_request_invalid');
}
