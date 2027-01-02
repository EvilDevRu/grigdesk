import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { runInNewContext } from 'node:vm';
import { Window } from '../../server/node_modules/happy-dom/lib/index.js';
import { createBrowserProtocol } from '../../server/src/lib/browser/browserProtocol.ts';
import { MARK_SOURCE } from '../../server/src/lib/browser/browserScreenshot.ts';
import { DOM_ACT_SOURCE, SNAPSHOT_SOURCE } from '../../server/src/lib/browser/pageSnapshot.ts';

const frame = {
  data: 'image',
  width: 300,
  height: 120,
};
const style = 'style="cursor:pointer; visibility:visible"';
const icon = '<div ' + style + '><svg><path></path></svg></div>';

interface ElementRef {
  ref: string;
  name: string;
  candidate?: true;
}

/**
 * Две соседние иконки без роли. Видимая ссылка в той же строке меняется
 * независимо от иконок. Движение мыши может открыть меню поверх цели.
 */
function fixture(t: TestContext) {
  const window = new Window();

  t.after(() => window.happyDOM.close());

  const { document } = window;

  document.body.innerHTML = '<section><span>Первая</span>' + icon + icon + '</section>'
    + '<button>Добавить</button><aside>Меню</aside>';

  const row = document.querySelector('section')!;
  const buttons = row.querySelectorAll('div');
  const cover = document.querySelector('aside')!;
  const documentState = {
    covered: false,
    offset: 0,
    allowed: true,
    epoch: 5,
    moves: 0,
    scrolls: 0,
    marks: 0,
  };
  const events: string[] = [];

  Object.defineProperty(document.querySelector('button')!, 'getBoundingClientRect', {
    value: () => ({ width: 80, height: 24 }),
  });

  buttons.forEach((element, index) => {
    Object.defineProperty(element, 'getBoundingClientRect', {
      value: () => {
        const left = index * 36 + documentState.offset;

        return {
          left,
          right: left + 32,
          top: 4,
          bottom: 36,
          width: 32,
          height: 32,
        };
      },
    });
    Object.defineProperty(element, 'scrollIntoView', { value: () => documentState.scrolls++ });
    element.addEventListener('click', () => events.push(index === 0 ? 'rotate' : 'delete'));
  });

  Object.defineProperty(document, 'elementFromPoint', {
    value: (x: number) => documentState.covered ? cover : buttons[x < 36 ? 0 : 1]!.querySelector('path'),
  });

  const context = {
    document,
    innerWidth: frame.width,
    innerHeight: frame.height,
    getComputedStyle: window.getComputedStyle.bind(window),
    MutationObserver: window.MutationObserver,
  };
  const act = runInNewContext(`(${DOM_ACT_SOURCE})`, context);
  const protocol = createBrowserProtocol({
    allowed: () => documentState.allowed,
    epoch: () => documentState.epoch,
    /**
     * Только последняя команда рисования заменена заглушкой. Вся геометрия,
     * выбор и повторная проверка вычисляются исходным сценарием в DOM.
     */
    async send(method, params) {
      switch (method) {
        case 'Page.getFrameTree':
          return { frameTree: { frame: { id: 'main' } } };
        case 'Page.createIsolatedWorld':
          return { executionContextId: 1 };
        case 'Runtime.evaluate':
          if ((params as { expression: string }).expression === SNAPSHOT_SOURCE) {
            return { result: { value: runInNewContext(SNAPSHOT_SOURCE, context) } };
          }

          return { result: { objectId: 'snapshot' } };
        case 'Runtime.callFunctionOn': {
          const request = params as { functionDeclaration: string; arguments: { value: unknown }[] };

          if (request.functionDeclaration === MARK_SOURCE) {
            documentState.marks++;
            assert.equal(request.arguments[2]!.value, 'e3');
            assert.equal((request.arguments[1]!.value as { left: number }).left, 36);

            return { result: { value: 'marked' } };
          }

          return { result: { value: act(request.arguments[0]!.value) } };
        }
        case 'Input.dispatchMouseEvent': {
          const { type, x, y } = params as {
            type: string;
            x: number;
            y: number;
          };
          const hit = document.elementFromPoint(x, y)!;

          events.push(type);

          if (type === 'mouseMoved') {
            documentState.moves++;
            hit.dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true }));
          } else if (type === 'mouseReleased') {
            hit.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
          }
        }
      }

      return {};
    },
  });
  const snapshot = async () => await protocol.snapshot() as unknown as {
    elements: ElementRef[];
    truncated: boolean;
  };

  return {
    document,
    row,
    buttons,
    snapshot,
    state: documentState,
    events,
    click: () => protocol.act({ action: 'click', ref: 'e3' }),
    mark: (capture = async () => frame, epoch = 5) => protocol.markedScreenshot(epoch, 'e3', capture),
  };
}

test('Иконки идут после кнопки, рамка не вводит события, клик выбирает только вторую', async (t) => {
  const { snapshot, mark, events, click, state } = fixture(t);
  const { elements } = await snapshot();

  assert.equal(elements.length, 3);
  assert.equal(elements[0]!.name, 'Добавить');
  assert.equal(elements[0]!.candidate, undefined);
  assert.equal(elements[1]!.candidate, true);
  assert.equal(elements[2]!.candidate, true);
  assert.equal(elements[2]!.name, '');
  assert.equal((await mark()).data, 'marked');
  assert.equal(events.length, 0);
  assert.equal((await click()).ok, true);
  assert.deepEqual(events, ['mouseMoved', 'mousePressed', 'mouseReleased', 'delete']);
  assert.equal(state.scrolls, 0);
});

test('Смена строки, замена SVG, сдвиг, блокировка или закрытие отменяют выбор', async (t) => {
  const { snapshot, row, state, buttons, mark, events, click } = fixture(t);
  const node = buttons[1]!;

  await snapshot();
  row.querySelector('span')!.textContent = 'Другая';
  await assert.rejects(click(), /stale_element/u);
  await assert.rejects(mark(), /stale_element/u);
  await snapshot();
  node.querySelector('path')!.setAttribute('d', 'M10 10');
  await assert.rejects(click(), /stale_element/u);
  await snapshot();
  state.offset = 1;
  await assert.rejects(click(), /stale_element/u);
  await snapshot();
  row.setAttribute('inert', '');
  await assert.rejects(click(), /stale_element/u);
  row.removeAttribute('inert');
  await snapshot();
  state.covered = true;
  await assert.rejects(click(), /stale_element/u);
  state.covered = false;
  await snapshot();
  node.remove();
  await assert.rejects(click(), /stale_element/u);
  assert.equal(events.length, 0);
});

test('Перекрытие после наведения оставляет только движение мыши', async (t) => {
  const { snapshot, row, state, events, click } = fixture(t);

  await snapshot();
  row.addEventListener('mousemove', () => {
    state.covered = true;
  });
  await assert.rejects(click(), /stale_element/u);
  assert.deepEqual(events, ['mouseMoved']);
});

test('Рамка не попадает на следующую страницу или перекрытый элемент и соблюдает отзыв', async (t) => {
  const { snapshot, state, mark, events } = fixture(t);

  await assert.rejects(mark(), /stale_page/u);
  await snapshot();
  await assert.rejects(mark(undefined, 4), /stale_page/u);
  await assert.rejects(mark(async () => {
    state.covered = true;

    return frame;
  }), /stale_element/u);
  state.covered = false;
  await assert.rejects(mark(async () => {
    state.epoch++;

    return frame;
  }), /stale_page/u);
  await snapshot();
  await assert.rejects(mark(async () => {
    state.allowed = false;

    return frame;
  }, state.epoch), /access_revoked/u);
  assert.equal(events.length, 0);
  assert.equal(state.marks, 0);
});

test('Скрытые, заблокированные, вложенные и унаследовавшие курсор иконки пропускаются', async (t) => {
  const { snapshot, buttons, row, state } = fixture(t);

  for (const attr of ['hidden', 'aria-hidden', 'aria-disabled', 'inert']) {
    row.setAttribute(attr, 'true');
    assert.equal((await snapshot()).elements.length, 1, attr);
    row.removeAttribute(attr);
  }

  state.covered = true;
  assert.equal((await snapshot()).elements.length, 1);
  state.covered = false;
  row.style.opacity = '0';
  assert.equal((await snapshot()).elements.length, 1);
  row.style.opacity = '1';
  row.style.cursor = 'pointer';
  assert.equal((await snapshot()).elements.length, 1);
  row.style.cursor = 'auto';
  buttons[0]!.setAttribute('role', 'button');
  buttons[1]!.innerHTML += '<button>Внутри</button>';
  assert.equal((await snapshot()).elements.some(element => element.candidate), false);
});

test('Лимит сохраняет приоритет обычных полей и сообщает о сокращённом снимке', async (t) => {
  const { snapshot, document } = fixture(t);

  for (let index = 0; index < 199; index++) {
    const input = document.createElement('input');

    Object.defineProperty(input, 'getBoundingClientRect', { value: () => ({ width: 30, height: 30 }) });
    document.body.appendChild(input);
  }

  const { truncated, elements } = await snapshot();

  assert.equal(truncated, true);
  assert.equal(elements.length, 200);
  assert.equal(elements.some(element => element.candidate), false);
});

test('Иконки внутри ролей и повторные hint\'ы не расходуют лимит кандидатов', async (t) => {
  const { snapshot, document } = fixture(t);
  const icons: HTMLElement[] = [];

  for (let index = 0; index < 1001; index++) {
    const wrapper = document.createElement('div');

    wrapper.setAttribute('role', 'presentation');
    wrapper.innerHTML = '<svg><path></path></svg>';
    document.body.appendChild(wrapper);
    icons.push(wrapper);
  }

  // Роль без действия не делает узел кандидатом: такие hint'ы не измеряются.
  assert.equal((await snapshot()).truncated, false);

  for (const wrapper of icons.slice(0, 998)) {
    wrapper.removeAttribute('role');
  }

  icons[997]!.innerHTML += '<img alt="">';

  // 998 декоративных иконок вместе с двумя иконками фикстуры дают 1000 измерений,
  // следующий hint — повтор того же узла, а не новая цель, после которой могли
  // остаться непроверенные кнопки.
  assert.equal((await snapshot()).truncated, false);
});
