import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

import { compileModule, webFile } from './helpers/compile-vue.js';

const { UI_LAYER_PRIORITIES } = await compileModule(webFile('src/services/layers/priorities.ts'));
const tokens = await readFile(new URL('../../web/src/styles/tokens.css', import.meta.url), 'utf8');

/**
 * Фиксированные поверхности шелла держат числа парными с картой приоритетов:
 * токен без карты и карта без токена — два источника правды, которые разъезжаются.
 */
function shellToken(name) {
  const match = tokens.match(new RegExp(`--${name}:\\s*(\\d+)\\s*;`));

  assert.ok(match, `токен --${name} обязан существовать в tokens.css`);

  return Number(match[1]);
}

test('токены шелла парны с картой приоритетов слоёв', () => {
  assert.equal(shellToken('z-tools'), UI_LAYER_PRIORITIES.tools);
  assert.equal(shellToken('z-dock'), UI_LAYER_PRIORITIES.dock);
});

test('ось шелла монотонна и всегда ниже dialog', () => {
  const toolPage = shellToken('z-tool-page');
  const recovery = shellToken('z-recovery');
  const tools = shellToken('z-tools');
  const dock = shellToken('z-dock');

  assert.ok(toolPage < recovery, 'страница инструмента ниже плашки восстановления');
  assert.ok(recovery < tools, 'плашка восстановления ниже рельсы инструментов');
  assert.ok(tools < dock, 'рельса ниже раскрытого меню дока');
  assert.ok(dock < UI_LAYER_PRIORITIES.dialog, 'меню дока ниже диалогов');
  assert.equal(UI_LAYER_PRIORITIES.dialog, 100);
  assert.equal(UI_LAYER_PRIORITIES['session-lock'], 500);
});
