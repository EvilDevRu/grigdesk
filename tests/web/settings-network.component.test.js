import assert from 'node:assert/strict';
import test from 'node:test';
import { settingsHarness } from './helpers/settings-harness.js';
import { assertSettingsFields } from './helpers/settings-consistency.js';

test('Сеть: тумблер сжатия ответов включён по умолчанию и уходит в prefs после применения', async (t) => {
  const h = await settingsHarness(t, 'system.network', 'PreferencesPage');

  assertSettingsFields(h.wrapper.element, h.module.SETTINGS_FIELDS, 'system.network');
  assert.equal(h.control.data.prefs.httpCompression, undefined, 'фикстура без ключа проверяет умолчание');

  const text = h.wrapper.text();

  assert.match(text, /Сжимать ответы сервера/);
  assert.match(text, /zstd, brotli или gzip/);
  assert.match(text, /Все устройства/);

  const toggle = h.wrapper.find('[role="switch"]');

  assert.equal(h.wrapper.findAll('[role="switch"]').length, 1);
  assert.equal(toggle.attributes('aria-checked'), 'true', 'без сохранённого значения тумблер включён');
  assert.equal(h.writes().length, 0);

  await toggle.trigger('click');

  assert.equal(toggle.attributes('aria-checked'), 'false');
  assert.equal(h.writes().length, 0, 'черновик не пишет API до применения');

  await h.settings.apply();

  assert.deepEqual(h.writes().map((call) => [call.method, call.path, call.body]), [
    ['POST', '/api/settings/prefs', { httpCompression: false }],
  ]);
  assert.equal(h.settings.getValue('prefs', 'httpCompression'), false,
    'подтверждённый ответ сервера применён');
  assert.equal(h.settings.snapshot.dirtyCount, 0);
});
