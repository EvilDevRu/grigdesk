import { Buffer } from 'node:buffer';

import { isPlainRecord } from '../../../../shared/lib/objects.ts';
import { publicRequestLog } from './browserRequests.ts';

const COMMAND_ERRORS = new Set([
  'browser_unavailable', 'browser_action_invalid', 'browser_result_invalid',
  'browser_access_denied', 'browser_owner_forbidden', 'browser_cancelled',
  'browser_tab_missing', 'browser_tab_busy', 'browser_origin_forbidden',
  'browser_navigation_pending', 'browser_port_unsupported', 'browser_executable_missing',
  'browser_launch_failed', 'browser_load_failed', 'browser_capture_failed',
  'browser_emulation_failed', 'browser_recording_missing',
  'browser_frame_missing', 'browser_execution_failed', 'browser_queue_full', 'browser_timeout',
  'browser_run_stale', 'browser_run_limit', 'browser_transport_dead',
  'browser_request_invalid', 'browser_request_too_large', 'browser_result_too_large',
  'browser_evidence_invalid', 'browser_evidence_limit',
  'outcome_unknown', 'access_revoked', 'stale_page', 'stale_element', 'invalid_fill', 'invalid_browser_url',
]);
const FIELDS = [
  'ok', 'tabId', 'url', 'pageEpoch', 'text', 'elements', 'console', 'truncated', 'tabs', 'width', 'height',
  'offline', 'hidden', 'simulated',
];

export interface BrowserImage {
  type: 'image';
  mimeType: 'image/jpeg';
  data: string;
}

type BrowserResult =
  | {
    ok: false;
    error: string;
    format?: never;
  }
  | {
    ok?: true;
    format?: never;
    [key: string]: unknown;
  }
  | {
    ok?: never;
    format: 'grigdesk-work-content-v1';
    content: [BrowserImage];
  };

/**
 * Чат и этап передают агенту только известные причины отказа команды.
 * Префикс browser_ сам по себе не разрешает публиковать текст исключения.
 */
export function browserErrorCode(
  value: unknown,
  fallback: 'browser_unavailable' | 'browser_execution_failed' = 'browser_unavailable',
): string {
  const code = value instanceof Error ? value.message : value;

  return typeof code === 'string' && COMMAND_ERRORS.has(code) ? code : fallback;
}

/**
 * Для чата, CLI и MCP оставляем одни и те же публичные поля.
 * Изображение допускается только в ответ на screenshot и собирается заново,
 * чтобы вложенные служебные поля и путь к файлу не попали в содержимое ответа.
 */
export function browserToolResult(value: unknown, action: unknown): BrowserResult {
  if (!isPlainRecord(value) || (value.ok !== undefined && typeof value.ok !== 'boolean')) {
    return { ok: false, error: 'browser_result_invalid' };
  }

  if (value.ok === false) {
    return { ok: false, error: browserErrorCode(value.error) };
  }

  if (action === 'requests') {
    return publicRequestLog(value);
  }

  if (action === 'screenshot' || value.format === 'grigdesk-work-content-v1') {
    const { content } = value;
    const image = Array.isArray(content) && content.length === 1 ? content[0] : null;

    if (action !== 'screenshot' || value.format !== 'grigdesk-work-content-v1'
      || !isPlainRecord(image) || image.type !== 'image' || image.mimeType !== 'image/jpeg'
      || typeof image.data !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/u.test(image.data)
      || Buffer.byteLength(image.data, 'base64') > 2 * 1024 * 1024) {
      return { ok: false, error: 'browser_result_invalid' };
    }

    return {
      format: 'grigdesk-work-content-v1',
      content: [{
        type: 'image',
        mimeType: 'image/jpeg',
        data: image.data,
      }],
    };
  }

  if (action === 'click' && value.ok === true && value.navigated === true) {
    return { ok: true, navigated: true };
  }

  const result: Record<string, unknown> = {};

  for (const key of FIELDS) {
    if (Object.hasOwn(value, key)) {
      result[key] = structuredClone(value[key]);
    }
  }

  if (action === 'snapshot' || action === 'console') {
    result.untrusted = true;
  }

  return result;
}
