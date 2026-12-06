import assert from 'node:assert/strict';
import test from 'node:test';

import { Window } from '../../web/node_modules/happy-dom/lib/index.js';
import { TRAPPED_Z_AUDIT } from '../../web/scripts/lib/trapped-z-audit.mjs';

const browser = new Window({ url: 'http://grigdesk.test/' });
for (const [key, value] of Object.entries({
  window: browser,
  document: browser.document,
  getComputedStyle: browser.getComputedStyle,
})) {
  Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
}

/**
 * Аудит живёт строкой выражения: он исполняется в Chrome через Runtime.evaluate
 * и здесь — на синтетическом happy-dom DOM тем же способом.
 */
function runAudit() {
  return new Function(`return ${TRAPPED_Z_AUDIT}`)();
}

test('свободный fixed-элемент в body не сообщается как пойманный', () => {
  document.body.innerHTML = '<section class="shell-surface" style="position: fixed; z-index: 80"></section>';

  assert.deepEqual(runAudit(), []);
});

test('липкая шапка с локальным стеком до 6 не попадает в аудит', () => {
  document.body.innerHTML = '<div><header style="position: sticky; z-index: 3"></header></div>';

  assert.deepEqual(runAudit(), []);
});

test('предок с transform ловит fixed-элемент с высоким z', () => {
  document.body.innerHTML = '<div class="wrapper" style="transform: translateX(4px)">'
    + '<section class="panel" style="position: fixed; z-index: 80"></section></div>';

  const errors = runAudit();

  assert.equal(errors.length, 1);
  assert.match(errors[0], /trapped z 80/);
  assert.match(errors[0], /wrapper/);
});

test('предок с isolation и positioned-предок с z ловят так же', () => {
  document.body.innerHTML = '<div style="isolation: isolate">'
    + '<section style="position: fixed; z-index: 70"></section></div>'
    + '<div style="display: grid"><div style="z-index: 1">'
    + '<section class="page" style="position: fixed; z-index: 20"></section></div></div>';

  const errors = runAudit();

  assert.equal(errors.length, 2);
  assert.match(errors[0], /trapped z 70/);
  assert.match(errors[1], /trapped z 20/);
});
