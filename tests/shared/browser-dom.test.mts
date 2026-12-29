import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

import { Window } from '../../server/node_modules/happy-dom/lib/index.js';

import { DOM_ACT_SOURCE } from '../../server/src/lib/browser/pageSnapshot.ts';

test('BR12-D: клик в скрытой вкладке активирует SVG-узел графа', async (t) => {
  const window = new Window();

  t.after(() => window.happyDOM.close());

  const svg = window.document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const gate = window.document.createElementNS('http://www.w3.org/2000/svg', 'g');
  const targets: unknown[] = [];

  gate.setAttribute('role', 'button');
  svg.appendChild(gate);
  window.document.body.appendChild(svg);
  svg.addEventListener('click', (event) => {
    targets.push(event.target);
  });

  assert.equal('click' in gate, false);

  const act = runInNewContext(`(${DOM_ACT_SOURCE})`, {
    __grigdeskBrowserNodes: new Map([['e1', gate]]),
    MouseEvent: window.MouseEvent,
  });

  const outcome = act({ action: 'click', ref: 'e1' });

  assert.equal(outcome.ok, true);
  assert.equal(targets.length, 1);
  assert.equal(targets[0] === gate, true);
});

test('BR12-F: прокрутка скрытой вкладки сдвигает страницу без ссылки на элемент', (t) => {
  const window = new Window();

  t.after(() => window.happyDOM.close());

  const act = runInNewContext(`(${DOM_ACT_SOURCE})`, { window });

  assert.equal(window.scrollY, 0);
  assert.equal(act({ action: 'scroll', deltaY: 600 }).ok, true);
  assert.equal(window.scrollY, 600);
  assert.equal(act({ action: 'scroll', deltaY: -200 }).ok, true);
  assert.equal(window.scrollY, 400);
});
