import assert from 'node:assert/strict';
import test from 'node:test';
import { createBrowserAccess } from '../../server/src/lib/browser/browserAccess.ts';

test('BR13-G: queued click не переживает revoke и новый grant тому же owner', async () => {
  let release = () => {};
  let entered = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const ready = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let mutations = 0;
  const access = createBrowserAccess({
    exists: async () => true,
    queue: async (_owner, _input, options) => {
      assert.equal(options.grantEpoch, 1);
      entered();
      await gate;

      if (!await options.authorize()) {
        throw new Error('browser_access_denied');
      }

      mutations += 1;

      return { ok: true };
    },
  });

  access.commitGrant('chat:a', {
    tabId: 'one',
    url: 'http://fixture.test/',
    grantEpoch: 1
  });

  const pending = access.invoke('chat:a', {
    action: 'click',
    tabId: 'one',
    ref: 'e1',
    pageEpoch: 2
  });

  await ready;
  access.tabChanged('one', 'revoked');
  // Даже повторная выдача с тем же номером не оживляет старую команду.
  access.commitGrant('chat:a', {
    tabId: 'one',
    url: 'http://fixture.test/',
    grantEpoch: 1
  });

  const rejected = assert.rejects(pending, /browser_access_denied/u);

  release();
  await rejected;
  assert.equal(mutations, 0);
  await assert.rejects(() => access.invoke('chat:other', { action: 'snapshot', tabId: 'one' }),
    /browser_access_denied/u);
});

test('BR13-close: закрытие вкладки сохраняет право инициатора на подтверждение', async () => {
  const access = createBrowserAccess({
    exists: async () => true,
    queue: async (_owner, _input, options) => {
      assert.equal(await options.authorize(), true);
      access.tabChanged('one', 'closed');
      assert.equal(await options.authorize(), true, 'ACK закрытой вкладки сохраняет право на ответ');
      await assert.rejects(() => access.invoke('chat:a', { action: 'snapshot', tabId: 'one' }),
        /browser_access_denied/u);

      return { ok: true };
    },
  });

  access.commitGrant('chat:a', {
    tabId: 'one',
    url: 'http://fixture.test/',
    grantEpoch: 1,
  });
  assert.deepEqual(await access.invoke('chat:a', { action: 'close', tabId: 'one' }), { ok: true });
  await assert.rejects(() => access.invoke('chat:a', { action: 'snapshot', tabId: 'one' }),
    /browser_access_denied/u);
});

test('BR13-close-revoke: явный отзыв отменяет ACK даже после исчезновения из списка', async () => {
  const access = createBrowserAccess({
    exists: async () => true,
    queue: async (_owner, _input, options) => {
      access.tabChanged('one', 'closed');
      access.tabChanged('one', 'revoked');
      assert.equal(await options.authorize(), false);

      return { ok: true };
    },
  });

  access.commitGrant('chat:a', {
    tabId: 'one',
    url: 'http://fixture.test/',
    grantEpoch: 1,
  });
  await assert.rejects(() => access.invoke('chat:a', { action: 'close', tabId: 'one' }),
    /browser_access_denied/u);
});

test('Поздний ответ open не возвращает отозванную выдачу и не заменяет новую', async () => {
  const owner = 'chat:a';
  const first = {
    tabId: 'one',
    url: 'https://fixture.test/',
    grantEpoch: 1,
  };
  const current = { ...first, grantEpoch: 3 };

  for (const resume of [false, true]) {
    const access = createBrowserAccess({
      exists: async () => true,
      queue: async (_owner, input) => {
        if (input.action === 'list') {
          return { ok: true, tabs: [first, current] };
        }

        access.commitGrant(owner, first);
        access.tabChanged(first.tabId, 'revoked');

        if (resume) {
          access.commitGrant(owner, current);
        }

        return { ok: true, ...first };
      },
    });

    await assert.rejects(() => access.invoke(owner, { action: 'open', url: first.url }),
      /browser_access_denied/u);
    assert.deepEqual(await access.invoke(owner, { action: 'list' }), {
      ok: true,
      tabs: resume ? [current] : [],
    });
  }
});

test('Повторный open той же страницы сохраняет право на ответ незавершённого snapshot', async () => {
  const owner = 'chat:a';
  const tab = {
    tabId: 'one',
    url: 'https://fixture.test/',
    grantEpoch: 1,
  };
  const access = createBrowserAccess({
    exists: async () => true,
    queue: async (_owner, input) => {
      if (input.action === 'open') {
        return { ok: true, ...tab };
      }

      await access.invoke(owner, { action: 'open', url: tab.url });

      return { ok: true };
    },
  });

  access.commitGrant(owner, tab);
  assert.deepEqual(await access.invoke(owner, { action: 'snapshot', tabId: tab.tabId }), { ok: true });
});
