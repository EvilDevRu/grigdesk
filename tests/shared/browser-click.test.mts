import assert from 'node:assert/strict';
import test from 'node:test';

import { parseBrowserAction } from '../../shared/browser/browserActions.ts';
import { createBrowserProtocol } from '../../server/src/lib/browser/browserProtocol.ts';
import { browserToolResult } from '../../server/src/lib/browser/browserResult.ts';

const point = { x: 34, y: 27 };
const click = { action: 'click', ref: 'e1' } as const;

type Change = 'navigate' | 'deny' | 'disconnect' | 'move' | 'cover' | 'invalid' | 'lost-page' | 'blocked';
type MouseInput = {
  type: string;
  x: number;
  y: number;
  button?: string;
  buttons?: number;
};

/**
 * Журнал отличает поиск цели от эффектов Chromium. На каждом шаге можно сменить
 * документ, отозвать доступ или потерять подтверждение уже отправленной команды.
 */
async function setup(when = '', change?: Change) {
  let epoch = 5;
  let allowed = true;
  let probes = 0;
  const events: MouseInput[] = [];
  const protocol = createBrowserProtocol({
    allowed: () => allowed,
    epoch: () => epoch,
    /**
     * Изолированный мир возвращает точку из снимка. Повторный запрос после
     * mouseMoved позволяет заметить перекрытие кнопки до нажатия.
     */
    async send(method, params) {
      switch (method) {
        case 'Page.getFrameTree':
          return { frameTree: { frame: { id: 'main' } } };
        case 'Page.createIsolatedWorld':
          return { executionContextId: 5 };
        case 'Runtime.evaluate':
          return { result: { objectId: 'world', value: {} } };
        case 'Runtime.callFunctionOn': {
          probes++;

          const name = probes === 1 ? 'resolve' : 'verify';

          interrupt(name);

          if (when === name && change === 'cover') {
            return { result: { value: { ok: false, code: 'stale_element' } } };
          }

          const x = when === name && change === 'invalid' ? Number.NaN
            : when === name && change === 'move' ? 77 : point.x;

          const value = {
            ok: true,
            x,
            y: point.y,
          };

          return { result: { value } };
        }
        case 'Input.dispatchMouseEvent': {
          const event = params as MouseInput;

          events.push(event);
          interrupt(event.type);
        }
      }

      return {};
    },
  });

  /**
   * Как в обработчике навигации сервера, старая ссылка теряется ещё до ответа CDP.
   * Отказ доступа независим от смены страницы и должен иметь приоритет.
   */
  function interrupt(phase: string) {
    if (when !== phase) {
      return;
    }

    if (change === 'navigate' || change === 'lost-page') {
      protocol.reset();
      epoch++;

      if (change === 'lost-page') {
        throw new Error('test page changed before dispatch');
      }
    } else if (change === 'deny') {
      allowed = false;
    } else if (change === 'blocked') {
      throw new Error('stale_page');
    } else if (change === 'disconnect') {
      throw new Error('test transport error');
    }
  }

  await protocol.snapshot();
  interrupt('before');

  return {
    protocol,
    events,
    probes: () => probes,
  };
}

test('Внешняя команда клика не задаёт точку, внутреннюю фазу или метод протокола', () => {
  const request = {
    ...click,
    tabId: 'page',
    pageEpoch: 5,
  };

  assert.deepEqual(parseBrowserAction(request), request);

  for (const extra of [point, { phase: 'container' }, { type: 'mousePressed' }, { container: true }]) {
    assert.throws(() => parseBrowserAction({ ...request, ...extra }), /browser_action_invalid/u);
  }
});

test('Клик проверяет цель после наведения и отправляет одно нажатие с отпусканием', async () => {
  const { protocol, events, probes } = await setup();

  assert.deepEqual(await protocol.act(click), { ok: true });
  assert.equal(probes(), 2);
  assert.deepEqual(events, [
    { type: 'mouseMoved', ...point },
    {
      type: 'mousePressed',
      ...point,
      button: 'left',
      buttons: 1,
      clickCount: 1,
    },
    {
      type: 'mouseReleased',
      ...point,
      button: 'left',
      buttons: 0,
      clickCount: 1,
    },
  ]);
});

test('До нажатия смена страницы инвалидирует команду без ввода', async () => {
  for (const phase of ['before', 'resolve', 'mouseMoved', 'verify']) {
    const { protocol, events } = await setup(phase, 'navigate');

    await assert.rejects(protocol.act(click), /stale_page/u, phase);
    assert.ok(events.every((event) => event.type === 'mouseMoved'));
  }
});

test('Потеря контекста при поиске цели или наведении происходит до нажатия', async () => {
  for (const phase of ['resolve', 'mouseMoved', 'verify']) {
    const { protocol, events } = await setup(phase, 'lost-page');

    await assert.rejects(protocol.act(click), /stale_page/u);
    assert.ok(events.every((event) => event.type === 'mouseMoved'));
  }
});

test('Смещённая, закрытая либо неверная цель останавливает ввод до mousePressed', async () => {
  for (const reason of ['move', 'cover', 'invalid'] as const) {
    const { protocol, events } = await setup('verify', reason);

    await assert.rejects(protocol.act(click), /stale_element/u);
    assert.deepEqual(events.map((event) => event.type), ['mouseMoved']);
  }

  const { protocol, events } = await setup('resolve', 'invalid');

  await assert.rejects(protocol.act(click), /stale_element/u);
  assert.equal(events.length, 0);
});

test('Переход при подтверждённом отпускании требует нового снимка и исключает повтор', async () => {
  const { protocol, events } = await setup('mouseReleased', 'navigate');
  const reply = await protocol.act(click);

  assert.deepEqual(reply, { ok: true, navigated: true });
  assert.deepEqual(browserToolResult(reply, 'click'), reply);
  await assert.rejects(protocol.act(click), /stale_page/u);
  assert.deepEqual(events.map((event) => event.type), ['mouseMoved', 'mousePressed', 'mouseReleased']);
});

test('Переход на нажатии и потеря ответа после ввода дают outcome_unknown без второго ввода', async () => {
  for (const [phase, change] of [
    ['mousePressed', 'navigate'],
    ['mousePressed', 'disconnect'],
    ['mouseReleased', 'disconnect'],
  ] as const) {
    const { protocol, events } = await setup(phase, change);

    await assert.rejects(protocol.act(click), /outcome_unknown/u);
    assert.equal(events.filter((event) => event.type === 'mousePressed').length, 1);
    assert.equal(events.at(-1)?.type, phase);
  }
});

test('Отказ в отправке отпускания после нажатия оставляет результат неизвестным', async () => {
  for (const phase of ['mousePressed', 'mouseReleased']) {
    const { protocol, events } = await setup(phase, 'blocked');
    const error = phase === 'mousePressed' ? /stale_page/u : /outcome_unknown/u;

    await assert.rejects(protocol.act(click), error);
    assert.equal(events.at(-1)?.type, phase);
  }
});

test('Смена страницы при вводе в DOM не подтверждает ввод и не запускает повтор', async () => {
  for (const action of ['fill', 'enter', 'upload', 'scroll'] as const) {
    const { protocol, probes, events } = await setup('resolve', 'navigate');

    await assert.rejects(protocol.act({ action, ref: 'e1' }), /outcome_unknown/u);
    assert.equal(probes(), 1);
    assert.equal(events.length, 0);
  }
});

test('После отзыва доступа нет следующего эффекта или подтверждения клика', async () => {
  for (const phase of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
    const { protocol, events } = await setup(phase, 'deny');

    await assert.rejects(protocol.act(click), /access_revoked/u);
    assert.equal(events.at(-1)?.type, phase);
  }
});

test('Публичный результат не переносит ложную навигацию и посторонние поля', () => {
  const input = {
    ok: true,
    navigated: true,
    private: 'hidden',
  };

  assert.deepEqual(browserToolResult(input, 'click'), { ok: true, navigated: true });
  assert.deepEqual(browserToolResult(input, 'list'), { ok: true });
  assert.deepEqual(browserToolResult({ ...input, navigated: 'true' }, 'click'), { ok: true });
  assert.deepEqual(browserToolResult({
    ...input,
    ok: false,
    error: 'stale_page',
  }, 'click'), { ok: false, error: 'stale_page' });
});
