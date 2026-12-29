import assert from 'node:assert/strict';
import test from 'node:test';

import { cliTranslator } from '../../cli/i18n.ts';

for (const [locale, build] of [
  ['ru_RU.UTF-8', 'Сборка утилит Go'],
  ['en_US.UTF-8', 'Build Go utilities'],
] as const) {
  test(`Voice входит в общую сборку утилит Go, ${locale}`, () => {
    const { t } = cliTranslator({ LANG: locale });

    assert.equal(t('steps.utilities.build'), build);
    assert.match(t('allDescription'), /Go/u);
  });
}
