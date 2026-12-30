import assert from 'node:assert/strict';
import test from 'node:test';

import { BROWSER_DESCRIPTOR } from '../../shared/browser/browserTool.ts';
import browser from '../../server/src/lib/executors/work-tools/browser.ts';
import { browserToolResult } from '../../server/src/lib/browser/browserResult.ts';
import { createFactoryBrowserMcp } from '../../server/src/lib/browser/factoryBrowserMcp.ts';

test('Вкладки: descriptor объясняет личный список и автоматическое закрытие после простоя', () => {
  assert.match(BROWSER_DESCRIPTOR.description, /Пустой list/u);
  assert.match(BROWSER_DESCRIPTOR.description, /open создаёт новую вкладку с отдельным хранилищем/u);
  assert.match(BROWSER_DESCRIPTOR.description, /нет адресной строки/u);
  assert.match(BROWSER_DESCRIPTOR.description, /через 5 минут/u);
  assert.match(BROWSER_DESCRIPTOR.description, /browser_tab_missing/u);
  assert.doesNotMatch(BROWSER_DESCRIPTOR.description, /browser_tab_limit/u);
});

test('Вкладки: ответ о закрытой странице не переносит чужие данные и произвольную подсказку', () => {
  const result = browserToolResult({
    ok: false,
    error: 'browser_tab_missing',
    message: 'Недоверенная подсказка',
    owner: 'other-agent',
  }, 'open');

  assert.deepEqual(result, { ok: false, error: 'browser_tab_missing' });
  assert.deepEqual(browserToolResult({ ok: false, error: 'access_revoked' }, 'open'), {
    ok: false,
    error: 'access_revoked',
  });
});

/**
 * Оба инструмента получают одну причину отказа в ответе либо в исключении.
 * Проверяем сам результат для модели, включая скрытие произвольного текста.
 */
async function checkFailure(reason: string, expected: string) {
  for (const throws of [false, true]) {
    const reject = async () => {
      if (throws) {
        throw new Error(reason);
      }

      return {
        ok: false,
        error: reason,
        message: 'Недоверенная подсказка',
      };
    };
    const input = { action: 'open', url: 'http://fixture.test/' };
    const failure = { ok: false, error: expected };
    const chat = await browser.invoke({
      browserOwner: 'fixture-owner',
      browserInvoke: reject,
    }, input);

    assert.deepEqual(chat, failure);

    const mcp = createFactoryBrowserMcp({
      FACTORY_STATE: '/fixture/state',
      FACTORY_RUN_TASK: '77',
      FACTORY_RUN_STAGE: 'CHECK',
      FACTORY_RUN_ID: 'fixture-run',
      FACTORY_RUN_EPOCH: '1',
      FACTORY_STATUS_MODE: 'request',
      FACTORY_STATUS_REQUEST_DIR: '/fixture/state/logs/runs/t77/CHECK/fixture-run/control-requests',
      FACTORY_ROUTE_BROWSER_POLICY: 'allow',
      FACTORY_BROWSER_ENABLED: '1',
      FACTORY_BROWSER_NONCE: 'ab'.repeat(32),
    }, {
      ready: async () => undefined,
      request: reject,
    });
    const result = await mcp.invoke(input);

    assert.equal(result.isError, true);
    assert.deepEqual(result.structuredContent, failure);
    assert.deepEqual(result.content, [{ type: 'text', text: JSON.stringify(failure) }]);
  }
}

test('Вкладки: чат и MCP возвращают причину отказа при открытии и работе со страницей', async () => {
  for (const code of [
    'browser_tab_missing', 'browser_tab_busy', 'browser_port_unsupported',
    'browser_executable_missing', 'browser_launch_failed', 'browser_capture_failed',
    'browser_load_failed', 'stale_page', 'stale_element', 'invalid_fill', 'invalid_browser_url',
    'outcome_unknown',
  ]) {
    await checkFailure(code, code);
  }
});

test('Вкладки: произвольный код и внутренние ошибки не попадают к модели', async () => {
  for (const code of ['browser_private_data', 'browser_ready_invalid', 'неизвестный отказ']) {
    await checkFailure(code, 'browser_unavailable');
  }
});
