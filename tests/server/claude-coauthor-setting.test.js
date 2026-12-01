import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import claude, {
  claudeProviderSettingsArgs,
} from '../../server/src/lib/executors/claude.ts';

/**
 * Извлекает JSON-слой `--settings` из аргументов запуска Claude.
 * Слой один на запуск; значение ключа читает сам CLI, ядро только доставляет.
 */
function settingsPayload(args) {
  return JSON.parse(args[args.indexOf('--settings') + 1]);
}

test('тумблер Co-Authored-By объявлен и по умолчанию выключен', () => {
  const declared = claude.settings.find((setting) => setting.id === 'coAuthoredBy');

  assert.ok(declared, 'ручка coAuthoredBy объявлена адаптером');
  assert.equal(declared.kind, 'toggle');
  assert.equal(declared.value, false);
});

test('без выбора человека трейлер запрещён явно, а не умолчанием CLI', () => {
  const payload = settingsPayload(claudeProviderSettingsArgs({}));

  assert.equal(payload.includeCoAuthoredBy, false);
});

test('включённый тумблер разрешает трейлер, выключенный запрещает', () => {
  assert.equal(
    settingsPayload(claudeProviderSettingsArgs({ coAuthoredBy: true })).includeCoAuthoredBy,
    true,
  );
  assert.equal(
    settingsPayload(claudeProviderSettingsArgs({ coAuthoredBy: false })).includeCoAuthoredBy,
    false,
  );
});

test('правда строки «truthy» из prefs не включает трейлер', () => {
  assert.equal(
    settingsPayload(claudeProviderSettingsArgs({ coAuthoredBy: 'yes' })).includeCoAuthoredBy,
    false,
  );
});

test('подписи coAuthoredBy переведены в обоих каталогах RU/EN', async () => {
  const base = new URL('../../shared/i18n/assets/locales/', import.meta.url);
  const expected = {
    ru: {
      label: claude.settings.find((setting) => setting.id === 'coAuthoredBy')?.label,
      hint: claude.settings.find((setting) => setting.id === 'coAuthoredBy')?.hint,
    },
    en: { label: 'Co-Authored-By in commits' },
  };

  for (const locale of ['ru', 'en']) {
    const catalog = JSON.parse(
      await readFile(new URL(`${locale}/settings.json`, base), 'utf8'),
    );
    // settings.json — уже содержимое пространства имён settings: builtinProviders на верхнем уровне.
    const entry = catalog.builtinProviders.claude.settings.coAuthoredBy;

    assert.ok(entry, `${locale}: ключ coAuthoredBy есть в каталоге`);
    assert.ok(entry.label, `${locale}: label не пуст`);
    assert.ok(entry.hint, `${locale}: hint не пуст`);
    assert.equal(entry.label, expected[locale].label, `${locale}: label совпадает с адаптером`);
  }
});

test('ключ уживается с нативными настройками и fastMode', () => {
  const payload = settingsPayload(claudeProviderSettingsArgs(
    { coAuthoredBy: true, fastMode: true },
    { directSshPolicy: false, nativeSettings: { payload: { ultracode: true } } },
  ));

  assert.equal(payload.includeCoAuthoredBy, true);
  assert.equal(payload.fastMode, true);
  assert.equal(payload.ultracode, true);
});
