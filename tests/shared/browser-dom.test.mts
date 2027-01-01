import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

import { Window } from '../../server/node_modules/happy-dom/lib/index.js';

import { createBrowserProtocol } from '../../server/src/lib/browser/browserProtocol.ts';
import { DOM_ACT_SOURCE, SNAPSHOT_SOURCE } from '../../server/src/lib/browser/pageSnapshot.ts';

/**
 * Модель передаёт команды движения и кнопки в DOM только после их получения от протокола.
 * Так тест отличает обычный click() от ввода мыши, не требуя установленного Chromium.
 */
async function clickInPage(window: Window) {
  const { document } = window;
  const context = {
    document,
    innerWidth: 800,
    innerHeight: 600,
    getComputedStyle: window.getComputedStyle.bind(window),
  };
  const act = runInNewContext(`(${DOM_ACT_SOURCE})`, context);
  const protocol = createBrowserProtocol({
    allowed: () => true,
    epoch: () => 1,
    /**
     * В ответ на движение меню может измениться. Положение цели проверяется
     * по элементу под указателем непосредственно в момент каждого события.
     */
    async send(method, params) {
      switch (method) {
        case 'Page.getFrameTree':
          return { frameTree: { frame: { id: 'main' } } };
        case 'Page.createIsolatedWorld':
          return { executionContextId: 1 };
        case 'Runtime.evaluate':
          return { result: { objectId: 'snapshot' } };
        case 'Runtime.callFunctionOn': {
          const request = params as { arguments: [{ value: unknown }] };

          return { result: { value: act(request.arguments[0].value) } };
        }
        case 'Input.dispatchMouseEvent': {
          const { type, x, y } = params as {
            type: string;
            x: number;
            y: number;
          };
          const hit = document.elementFromPoint(x, y)!;
          const event = type === 'mouseMoved' ? 'pointermove'
            : type === 'mousePressed' ? 'pointerdown' : 'pointerup';

          hit.dispatchEvent(new window.PointerEvent(event, { bubbles: true, pointerType: 'mouse' }));

          if (type === 'mouseReleased') {
            hit.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
          }
        }
      }

      return {};
    },
  });
  const { elements } = runInNewContext(SNAPSHOT_SOURCE, context);

  await protocol.snapshot();

  return (role: string) => protocol.act({
    action: 'click',
    ref: elements.find((item: { role: string }) => item.role === role).ref,
  });
}

test('Выпадающий список получает pointerdown до click и не активируется дважды', async (t) => {
  const window = new Window();

  t.after(() => window.happyDOM.close());

  const { document } = window;

  document.body.innerHTML = '<div role="combobox"><span>Выбрать</span></div><div id="cover"></div>';

  const trigger = document.querySelector('[role=combobox]')!;
  const label = trigger.querySelector('span')!;
  const cover = document.querySelector('#cover')!;
  const events: string[] = [];
  let hit: typeof cover = label;

  Object.defineProperty(trigger, 'getBoundingClientRect', {
    value: () => ({
      left: -10,
      top: 10,
      right: 50,
      bottom: 30,
      width: 60,
      height: 20,
    }),
  });
  Object.defineProperty(document, 'elementFromPoint', {
    value(x: number, y: number) {
      assert.deepEqual([x, y], [25, 20]);

      return hit;
    },
  });

  for (const name of ['pointermove', 'pointerdown', 'pointerup', 'click']) {
    trigger.addEventListener(name, () => events.push(name));
  }

  const click = await clickInPage(window);

  assert.equal((await click('combobox')).ok, true);
  assert.deepEqual(events, ['pointermove', 'pointerdown', 'pointerup', 'click']);
  trigger.addEventListener('pointermove', () => {
    hit = cover;
  }, { once: true });
  await assert.rejects(click('combobox'), /stale_element/u);
  assert.deepEqual(events.slice(4), ['pointermove']);
  hit = label;

  for (const role of ['option', 'menuitem', 'menuitemcheckbox', 'menuitemradio']) {
    label.setAttribute('role', role);
    await assert.rejects(click('combobox'), /stale_element/u);
  }

  label.removeAttribute('role');
  trigger.setAttribute('aria-disabled', 'true');
  await assert.rejects(click('combobox'), /stale_element/u);
  assert.equal(events.length, 5);
});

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

  Object.defineProperty(gate, 'getBoundingClientRect', {
    value: () => ({
      left: 10,
      top: 5,
      right: 80,
      bottom: 30,
      width: 70,
      height: 25,
    }),
  });
  Object.defineProperty(window.document, 'elementFromPoint', { value: () => gate });

  const click = await clickInPage(window);
  const outcome = await click('button');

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

test('Снимок и действия работают с таблицей, полем правки и скрытым выбором CSV', async (t) => {
  const window = new Window();

  t.after(() => window.happyDOM.close());

  const { document } = window;

  document.body.innerHTML = '<div role="columnheader">Фраза</div><div role="gridcell">Текст</div>'
    + '<input type="text"><input type="file" accept=".csv" style="display:none">';

  const input = document.querySelector('input[type=text]')!;
  const upload = document.querySelector('input[type=file]')!;
  const rect = {
    width: 40,
    height: 20,
    left: 2,
    right: 42,
    top: 4,
    bottom: 24,
  };
  const cell = document.querySelector('[role=gridcell]')!;

  for (const element of document.body.children) {
    Object.defineProperty(element, 'getBoundingClientRect', { value: () => rect });
  }

  Object.defineProperty(document, 'elementFromPoint', { value: () => cell });

  const context = {
    document,
    innerWidth: 800,
    innerHeight: 600,
    getComputedStyle: window.getComputedStyle.bind(window),
    File: window.File,
    DataTransfer: window.DataTransfer,
    Event: window.Event,
    KeyboardEvent: window.KeyboardEvent,
  };
  const { elements } = runInNewContext(SNAPSHOT_SOURCE, context);
  const act = runInNewContext(`(${DOM_ACT_SOURCE})`, context);
  const events: string[] = [];

  assert.equal(elements[2].role, 'columnheader');
  assert.equal(elements[3].role, 'gridcell');
  assert.equal(elements[1].type, 'file');
  assert.equal(elements[1].hidden, true);
  assert.equal(elements[1].accept, '.csv');
  assert.equal(act({ action: 'hover', ref: elements[3].ref }).x, 22);

  for (const type of ['keydown', 'keyup']) {
    input.addEventListener(type, (event) => {
      if (event instanceof window.KeyboardEvent) {
        events.push(event.key);
      }
    });
  }

  assert.equal(act({ action: 'enter', ref: elements[0].ref }).ok, true);
  assert.deepEqual(events, ['Enter', 'Enter']);
  upload.addEventListener('change', () => events.push('change'));

  const row = 'Фраза,Группа\nпример,';
  const file = upload as InstanceType<typeof window.HTMLInputElement>;

  assert.equal(act({
    action: 'upload',
    ref: elements[1].ref,
    text: row,
  }).ok, true);
  assert.equal(file.files![0]!.name, 'test.csv');
  assert.equal(await file.files![0]!.text(), row);
  assert.equal(events.at(-1), 'change');
  assert.equal(act({
    action: 'upload',
    ref: elements[0].ref,
    text: row,
  }).ok, false);
  assert.equal(act({ action: 'click', ref: elements[1].ref }).ok, false);
  cell.remove();
  assert.equal(act({ action: 'hover', ref: elements[3].ref }).code, 'stale_element');
});

test('Клик по заголовку попадает в подпись сортировки и не нажимает соседние элементы', async (t) => {
  const window = new Window();

  t.after(() => window.happyDOM.close());

  const { document } = window;

  document.body.innerHTML = '<div role="columnheader" tabindex="-1">'
    + '<div role="presentation"><div data-ref="eLabel" role="presentation"><span>Фразы</span></div>'
    + '<button><span>Меню</span></button><label><input type="checkbox"><span>Все</span></label></div>'
    + '</div><div role="gridcell"><span>alpha</span></div><div id="overlay"></div>';

  const header = document.querySelector('[role=columnheader]')!;
  const label = header.querySelector('[data-ref=eLabel]')!;
  const cell = document.querySelector('[role=gridcell]')!;
  const events: string[] = [];
  let hit = label;

  for (const element of [header, cell]) {
    Object.defineProperty(element, 'getBoundingClientRect', {
      value: () => ({
        width: 100,
        height: 24,
        left: 20,
        right: 120,
        top: 40,
        bottom: 64,
      }),
    });
  }

  Object.defineProperty(document, 'elementFromPoint', { value: () => hit, configurable: true });
  header.addEventListener('click', () => events.push('header'));
  label.addEventListener('click', () => events.push('sort'));
  header.querySelector('button')!.addEventListener('click', () => events.push('menu'));
  header.querySelector('label')!.addEventListener('click', () => events.push('select'));
  cell.querySelector('span')!.addEventListener('click', () => events.push('child'));

  const click = await clickInPage(window);

  assert.equal((await click('columnheader')).ok, true);
  hit = label.querySelector('span')!;
  assert.equal((await click('columnheader')).ok, true);
  assert.deepEqual(events, ['sort', 'header', 'sort', 'header']);

  for (const selector of ['button span', 'label span', '[role=columnheader]']) {
    hit = document.querySelector(selector)!;
    assert.equal((await click('columnheader')).ok, true);
  }

  assert.deepEqual(events.slice(4), ['header', 'header', 'header']);

  // Пока проверяются права, вместо вложенной кнопки могла появиться подпись.
  // Такое изменение не должно превращать выбор контейнера в повторную активацию.
  hit = header.querySelector('button')!;

  const before = document.elementFromPoint;
  let changed = false;

  Object.defineProperty(document, 'elementFromPoint', {
    value() {
      if (changed) {
        return label;
      }

      changed = true;

      return hit;
    },
  });
  await assert.rejects(click('columnheader'), /stale_element/u);
  assert.equal(events.length, 7);
  Object.defineProperty(document, 'elementFromPoint', { value: before });
  hit = document.querySelector('#overlay')!;
  await assert.rejects(click('columnheader'), /stale_element/u);
  hit = cell.querySelector('span')!;
  assert.equal((await click('gridcell')).ok, true);
  assert.equal(events.length, 7);
  header.remove();
  await assert.rejects(click('columnheader'), /stale_element/u);
});

test('Снимок передаёт порядок строк виртуальной таблицы независимо от порядка её узлов', (t) => {
  const window = new Window();

  t.after(() => window.happyDOM.close());

  const { document } = window;

  document.body.innerHTML = '<div role="columnheader" aria-sort="ascending">Список</div>'
    + '<div role="row" aria-rowindex="3"><div role="gridcell">zulu</div></div>'
    + '<div role="row" aria-rowindex="2"><div role="gridcell">alpha</div></div>'
    + '<div role="columnheader" aria-sort="invalid">Другой</div>'
    + '<div role="gridcell" aria-rowindex="-5">Без номера</div>';

  for (const element of document.querySelectorAll('[role]')) {
    Object.defineProperty(element, 'getBoundingClientRect', { value: () => ({ width: 40, height: 20 }) });
  }

  const context = { document, getComputedStyle: window.getComputedStyle.bind(window) };
  const { elements } = runInNewContext(SNAPSHOT_SOURCE, context);

  assert.equal(elements[0].ariaSort, 'ascending');
  assert.equal(elements[1].ariaRowIndex, 3);
  assert.equal(elements[2].ariaRowIndex, 2);
  assert.equal(elements[3].ariaSort, undefined);
  assert.equal(elements[4].ariaRowIndex, undefined);

  document.querySelector('[role=columnheader]')!.setAttribute('aria-sort', 'descending');
  document.querySelector('[role=row]')!.setAttribute('aria-rowindex', '2');

  const next = runInNewContext(SNAPSHOT_SOURCE, context);

  assert.equal(next.elements[0].ariaSort, 'descending');
  assert.equal(next.elements[1].ariaRowIndex, 2);
});

test('Наведение двигает мышь по координатам снимка и прекращается при смене страницы', async () => {
  let epoch = 5;
  let changed = false;
  const sent: unknown[] = [];
  const protocol = createBrowserProtocol({
    allowed: () => true,
    epoch: () => epoch,
    /**
     * Эмулируем только обмен протокола с изолированным миром.
     * Переход на другую страницу должен остановить последующее движение мыши.
     */
    async send(method, params) {
      switch (method) {
        case 'Page.getFrameTree':
          return { frameTree: { frame: { id: 'frame' } } };
        case 'Page.createIsolatedWorld':
          return { executionContextId: 5 };
        case 'Runtime.evaluate':
          return { result: { objectId: 'world', value: {} } };
        case 'Runtime.callFunctionOn': {
          if (changed) {
            epoch++;
          }

          const value = {
            ok: true,
            x: 21,
            y: 13,
          };

          return { result: { value } };
        }
        case 'Input.dispatchMouseEvent':
          sent.push(params);
      }

      return {};
    },
  });
  const action = { action: 'hover' as const, ref: 'e1' };

  await protocol.snapshot();
  await protocol.act(action);
  assert.deepEqual(sent, [{
    type: 'mouseMoved',
    x: 21,
    y: 13,
  }]);

  changed = true;
  await assert.rejects(protocol.act(action), /stale_page/u);
  assert.equal(sent.length, 1);
});
