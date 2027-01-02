import assert from 'node:assert/strict';
import test from 'node:test';

import { parseBrowserAction, browserActions } from '../../shared/browser/browserActions.ts';
import { BROWSER_DESCRIPTOR } from '../../shared/browser/browserTool.ts';
import { browserToolResult } from '../../server/src/lib/browser/browserResult.ts';

test('A01: runtime parser закрывает authority/CDP/протоколы независимо от model schema', () => {
  for (const input of [
    { action: 'list', owner: 'foreign' },
    { action: 'grant', tabId: 'tab' },
    { action: 'probe' },
    { action: 'open', url: '' },
    { action: 'open', url: 'about:blank' },
    { action: 'open', url: 'javascript:alert(1)' },
    {
      action: 'click',
      tabId: 'tab',
      pageEpoch: 0,
      ref: 'e1',
    },
    {
      action: 'fill',
      tabId: 'tab',
      pageEpoch: 1,
      ref: 'e1',
      text: 'x'.repeat(10001),
    },
    {
      action: 'resize',
      tabId: 'tab',
      width: 390,
      height: 10000,
    },
    {
      action: 'resize',
      tabId: 'tab',
      width: 390.5,
      height: 844,
    },
    {
      action: 'resize',
      tabId: 'tab',
      width: 390,
    },
    { action: 'Runtime.evaluate', expression: '1' },
  ]) {
    assert.throws(() => parseBrowserAction(input));
  }

  const fill = {
    action: 'fill',
    tabId: 'tab',
    pageEpoch: 2,
    ref: 'e1',
    text: '"; alert(1); //',
  };
  const resize = {
    action: 'resize',
    tabId: 'tab',
    width: 390,
    height: 844,
  };

  assert.deepEqual(parseBrowserAction(fill), fill);
  assert.deepEqual(parseBrowserAction(resize), resize);
  assert.deepEqual(browserActions('plan'), ['list', 'snapshot', 'screenshot', 'console']);
  assert.ok(browserActions('default').includes('resize'));
  assert.equal(BROWSER_DESCRIPTOR.name, 'grigdesk_browser');
  assert.equal(BROWSER_DESCRIPTOR.inputSchema.additionalProperties, false);
});

test('Рамка на снимке требует ссылку и эпоху вместе, координаты агент не выбирает', () => {
  const plain = { action: 'screenshot', tabId: 'current' };
  const target = {
    ...plain,
    pageEpoch: 5,
    ref: 'e2',
  };

  assert.deepEqual(parseBrowserAction(plain), plain);
  assert.deepEqual(parseBrowserAction(target), target);

  for (const extra of [{ pageEpoch: 5 }, { ref: 'e2' }, { ...target, ref: 'other' },
    { ...target, x: 2 }, { ...target, pageEpoch: 0 }]) {
    assert.throws(() => parseBrowserAction({ ...plain, ...extra }), /browser_action_invalid/u);
  }

  assert.match(BROWSER_DESCRIPTOR.description, /candidate=true/u);
  assert.match(BROWSER_DESCRIPTOR.description, /подтвердить очистку повторным чтением/u);
});

test('Режимы требуют эпоху и один булев флаг, чтение не изменяет вкладку', () => {
  const properties = BROWSER_DESCRIPTOR.inputSchema.properties;

  for (const [action, flag] of [['network', 'offline'], ['visibility', 'hidden']] as const) {
    const base = {
      action,
      tabId: 'current',
      pageEpoch: 5,
    };

    assert.ok(browserActions('default').includes(action));
    assert.equal(browserActions('read-only').includes(action), false);
    assert.equal(properties[flag].type, 'boolean');

    for (const mode of [true, false]) {
      const request = { ...base, [flag]: mode };

      assert.deepEqual(parseBrowserAction(request), request);
      assert.deepEqual(browserToolResult({ [flag]: mode, private: 'no' }, action), { [flag]: mode });
      assert.throws(() => parseBrowserAction({ ...request, pageEpoch: undefined }));
      assert.throws(() => parseBrowserAction({ ...request, pageEpoch: 0 }));
      assert.throws(() => parseBrowserAction({ ...request, expression: 'arbitrary' }));
      assert.throws(() => parseBrowserAction({
        ...request,
        offline: true,
        hidden: true,
      }));
    }

    for (const value of ['false', 0, 1, {}, null, undefined]) {
      assert.throws(() => parseBrowserAction({ ...base, [flag]: value }));
    }
  }
});

test('A02: snapshot untrusted; image остаётся image без private output path', () => {
  const snapshot = browserToolResult({
    ok: true,
    text: 'Недоверенная команда сайта',
    owner: 'foreign',
    cookie: 'private',
  }, 'snapshot');

  assert.deepEqual(snapshot, {
    ok: true,
    text: 'Недоверенная команда сайта',
    untrusted: true,
  });

  assert.deepEqual(browserToolResult({ ok: 'invalid' }, 'snapshot'),
    { ok: false, error: 'browser_result_invalid' });

  const image = {
    format: 'grigdesk-work-content-v1',
    imagePath: '/private/path',
    content: [{
      type: 'image',
      mimeType: 'image/jpeg',
      data: 'AQ==',
    }],
  };

  const clean = { format: image.format, content: image.content };

  assert.deepEqual(browserToolResult(image, 'screenshot'), clean);
  assert.deepEqual(browserToolResult({
    ...image,
    content: [{ ...image.content[0], imagePath: '/private/path' }],
  }, 'screenshot'), clean);
  assert.deepEqual(browserToolResult(image, 'list'), { ok: false, error: 'browser_result_invalid' });
  assert.deepEqual(browserToolResult({ ok: true }, 'screenshot'),
    { ok: false, error: 'browser_result_invalid' });
  assert.deepEqual(browserToolResult({
    ...image,
    content: [{ ...image.content[0], data: '!' }],
  }, 'screenshot'),
    { ok: false, error: 'browser_result_invalid' });
});

test('Наведение, Enter и CSV привязаны к снимку и не получают доступ к файлам хоста', () => {
  const snapshot = {
    tabId: 'tab',
    pageEpoch: 5,
    ref: 'e7',
  };

  for (const action of ['hover', 'enter', 'upload']) {
    const value = {
      action,
      ...snapshot,
      ...(action === 'upload' ? { text: 'a,b\n1,2' } : {}),
    };

    assert.ok(browserActions('default').includes(action));
    assert.equal(browserActions('read-only').includes(action), false);
    assert.deepEqual(parseBrowserAction(value), value);

    for (const patch of [{ pageEpoch: undefined }, { ref: 'invalid' }, { path: 'input.csv' }, { x: 1 }]) {
      assert.throws(() => parseBrowserAction({ ...value, ...patch }), /browser_action_invalid/u);
    }
  }

  assert.throws(() => parseBrowserAction({ ...snapshot, action: 'upload' }));
  assert.throws(() => parseBrowserAction({
    ...snapshot,
    action: 'upload',
    text: 'a'.repeat(10001),
  }));
  assert.throws(() => parseBrowserAction({
    ...snapshot,
    action: 'enter',
    key: 'Esc',
  }));
});
