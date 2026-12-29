import assert from 'node:assert/strict';
import test from 'node:test';
import { settingsHarness } from './helpers/settings-harness.js';

const reference = { provider: 'fixture', model: 'repo/model:tag' };

/**
 * В каталоге есть исполнитель без текстового транспорта и модель без ускорения.
 * Вложенная запись на сервере сохраняет нетронутые поля.
 */
function prepare({ control, providers }) {
  const provider = providers.providers[0];

  provider.capabilities = { untrustedText: true };
  provider.chatSpeed = { modes: ['standard', 'fast', 'ultrafast'] };
  provider.models = [
    {
      id: reference.model,
      name: 'Основная',
      efforts: ['low', 'high'],
      chatSpeedModes: ['fast'],
    },
    { id: 'plain', name: 'Обычная' },
  ];
  providers.providers.push({
    id: 'other',
    name: 'Только чат',
    available: true,
    models: [{ id: 'hidden' }],
  });
  control.handlers['/api/settings/prefs'] = ({ body }) => {
    Object.assign(control.data.prefs.chatTitle, body?.chatTitle);

    return new Response(JSON.stringify(control.data.prefs));
  };
}

test('Названия включены, выбор уточняет доступные ступени и сохраняется общим Apply', async (t) => {
  const h = await settingsHarness(t, 'automation.titles', 'PreferencesPage', { prepare });
  const toggle = h.wrapper.get('[role="switch"]');
  const model = h.wrapper.get('select');

  assert.equal(toggle.attributes('aria-checked'), 'true');
  assert.equal(h.wrapper.findAll('select').length, 1);
  assert.equal(h.wrapper.findAll('optgroup').length, 1);
  assert.match(h.wrapper.text(), /Модель чата/);
  await model.setValue(JSON.stringify(reference));

  const [, effort, speed] = h.wrapper.findAll('select');

  assert.deepEqual(effort.findAll('option').map((item) => item.element.value), ['', 'low', 'high']);
  assert.deepEqual(speed.findAll('option').map((item) => item.element.value), ['', 'standard', 'fast']);
  await effort.setValue('high');
  await speed.setValue('fast');
  assert.equal(h.writes().length, 0);
  await h.settings.apply();
  assert.deepEqual(h.writes()[0].body, {
    chatTitle: {
      modelRef: reference,
      effort: 'high',
      speed: 'fast',
    },
  });
  await toggle.trigger('click');
  assert.equal(model.element.disabled, true);
  assert.equal(speed.element.disabled, true);
  await h.settings.apply();
  assert.deepEqual(h.writes()[1].body, { chatTitle: { enabled: false } });
  assert.equal(h.settings.getValue('prefs', 'chatTitleSpeed'), 'fast');
  await toggle.trigger('click');
  await model.setValue(JSON.stringify({ provider: 'fixture', model: 'plain' }));
  assert.equal(h.wrapper.findAll('select').length, 1);
  await h.settings.apply();
  assert.deepEqual(h.writes()[2].body.chatTitle, {
    enabled: true,
    modelRef: { provider: 'fixture', model: 'plain' },
    effort: '',
    speed: '',
  });
  await model.setValue('');
  await h.settings.apply();
  assert.deepEqual(h.writes()[3].body.chatTitle, {
    modelRef: null,
    effort: '',
    speed: '',
  });
});

test('Исчезнувшая скорость остаётся видимой до сброса, перевод не меняет значения', async (t) => {
  const h = await settingsHarness(t, 'automation.titles', 'PreferencesPage', {
    prepare(input) {
      prepare(input);
      Object.assign(input.control.data.prefs.chatTitle, { modelRef: reference, speed: 'ultrafast' });
    },
  });

  assert.match(h.wrapper.text(), /ultrafast/);
  h.module.setUiLocale('en');
  await h.flushPromises();

  try {
    assert.match(h.wrapper.text(), /Generate chat titles with AI/);
    assert.equal(h.writes().length, 0);
    await h.wrapper.findAll('select')[2].setValue('');
    await h.settings.apply();
    assert.deepEqual(h.writes()[0].body, { chatTitle: { speed: '' } });
  } finally {
    h.module.setUiLocale('ru');
  }
});

test('Старый сервер без настройки не предлагает сохранить неподдерживаемый флаг', async (t) => {
  const h = await settingsHarness(t, 'automation.titles', 'PreferencesPage', {
    prepare({ control }) {
      delete control.data.prefs.chatTitle;
    },
  });

  assert.match(h.wrapper.text(), /Обновите сервер/);
  assert.equal(h.wrapper.find('[role="switch"]').exists(), false);
  assert.equal(h.writes().length, 0);
});
