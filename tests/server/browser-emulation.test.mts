import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';

import { createChromiumPage } from '../../server/src/lib/browser/serverChromium.ts';
import { parseBrowserAction } from '../../shared/browser/browserActions.ts';

class PageDocument extends EventTarget {
  get hidden() {
    return false;
  }

  get visibilityState() {
    return 'visible';
  }
}

/**
 * Вкладка без процесса Chromium. Выполняем реальную функцию изменения документа
 * и её обратное действие, а сеть и изменение размера фиксируем на уровне контекста.
 */
async function fixture(beforeNetwork?: (offline: boolean) => Promise<void>) {
  const events: string[] = [];
  const doc = new PageDocument();
  const frame = { url: () => 'https://example.test/next' };
  const page = Object.assign(new EventEmitter(), {
    mainFrame: () => frame,
    async setViewportSize(size: { width: number }) {
      events.push('width=' + size.width);
    },
    async evaluateHandle() {
      return {
        dispose: async () => {},
        async evaluateHandle(hide: (target: PageDocument) => () => boolean) {
          const show = hide(doc);

          return {
            dispose: async () => {},
            evaluate: async (fn: (callback: () => boolean) => boolean) => fn(show),
          };
        },
      };
    },
  });
  const context = Object.assign(new EventEmitter(), {
    newPage: async () => page,
    newCDPSession: async () => ({}),
    route: async () => {},
    async setOffline(offline: boolean) {
      await beforeNetwork?.(offline);
      events.push(offline ? 'offline' : 'online');
    },
  });
  let epoch = 5;
  let allowed = true;
  const surface = await createChromiumPage(context as unknown as Parameters<typeof createChromiumPage>[0], {
    epoch: () => epoch,
    allowed: () => allowed,
    navigated() {
      epoch++;
    },
    closed() {
      events.push('closed');
    },
  }, 0);

  doc.addEventListener('visibilitychange', () => {
    events.push(doc.visibilityState + ':' + doc.hidden);
  });

  const guard = async () => {
    if (!allowed) {
      throw new Error('access_revoked');
    }
  };

  return {
    doc,
    events,
    act: (action: string, params = {}) => surface.agent(parseBrowserAction({
      tabId: 'current',
      action,
      ...params,
    }), guard),
    navigate: () => page.emit('framenavigated', frame),
    takeover() {
      allowed = false;
      surface.reset();
    },
  };
}

test('Видимость меняет только текущий документ, повтор не дублирует событие', async () => {
  const a = await fixture();
  const b = await fixture();
  const hidden = { hidden: true, pageEpoch: 5 };

  assert.deepEqual(await a.act('visibility', hidden), {
    ok: true,
    hidden: true,
    simulated: true,
  });
  await a.act('visibility', hidden);
  assert.equal(a.doc.hidden, true);
  assert.equal(b.doc.hidden, false);
  await a.act('visibility', { hidden: false, pageEpoch: 5 });
  await a.act('visibility', { hidden: false, pageEpoch: 5 });
  assert.equal(Object.hasOwn(a.doc, 'hidden'), false);
  assert.equal(Object.hasOwn(a.doc, 'visibilityState'), false);
  assert.deepEqual(a.events, ['hidden:true', 'visible:false']);
  assert.deepEqual(b.events, []);
});

test('Навигация восстанавливает сеть, затем размер и видимость. Старая эпоха ничего не меняет', async () => {
  const a = await fixture();

  await a.act('resize', { width: 390, height: 820 });
  await a.act('visibility', { hidden: true, pageEpoch: 5 });
  await a.act('network', { offline: true, pageEpoch: 5 });
  a.navigate();
  await a.act('console');
  assert.deepEqual(a.events, [
    'width=390', 'hidden:true', 'offline', 'online', 'width=1280', 'visible:false',
  ]);
  await a.act('network', { offline: true, pageEpoch: 6 });
  await assert.rejects(a.act('network', { offline: false, pageEpoch: 5 }), /stale_page/u);
  await assert.rejects(a.act('visibility', { hidden: true, pageEpoch: 5 }), /stale_page/u);
  assert.equal(a.events.at(-1), 'offline');
  assert.deepEqual(await a.act('network', { offline: false, pageEpoch: 6 }), { ok: true, offline: false });
  assert.equal(a.events.at(-1), 'online');
});

test('Перехват при незавершённой команде возвращает условия до следующего ввода', async () => {
  let started!: () => void;
  let finish!: () => void;
  const applying = new Promise<void>((resolve) => {
    started = resolve;
  });
  const barrier = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const a = await fixture(async (offline) => {
    if (offline) {
      started();
      await barrier;
    }
  });

  await a.act('visibility', { hidden: true, pageEpoch: 5 });

  const pending = a.act('network', { offline: true, pageEpoch: 5 });

  await applying;
  a.takeover();
  finish();
  await assert.rejects(pending, /access_revoked/u);
  await assert.rejects(a.act('console'), /access_revoked/u);
  assert.deepEqual(a.events, ['hidden:true', 'offline', 'online', 'visible:false']);
});

test('При отказе сброса закрывается только вкладка с нарушенными условиями', async () => {
  const a = await fixture(async (offline) => {
    if (!offline) {
      throw new Error('closed context');
    }
  });
  const b = await fixture();

  await a.act('network', { offline: true, pageEpoch: 5 });
  a.navigate();
  await a.act('console');
  assert.deepEqual(a.events, ['offline', 'closed']);
  assert.deepEqual(b.events, []);
});

test('Собственная подмена свойств сайтом не считается успешной имитацией', async () => {
  const a = await fixture();

  Object.defineProperty(a.doc, 'hidden', { value: false });
  await assert.rejects(a.act('visibility', { hidden: true, pageEpoch: 5 }), /browser_emulation_failed/u);
  assert.equal(a.doc.hidden, false);
  assert.deepEqual(a.events, []);
});
