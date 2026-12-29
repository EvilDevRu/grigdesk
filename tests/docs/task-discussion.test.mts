import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { DISCUSSION_LIMITS } from '../../server/src/lib/trackers/taskDiscussion.ts';
import { TICKET_LIMITS } from '../../server/src/lib/factoryTicket.ts';

const root = new URL('../../', import.meta.url);

for (const language of ['ru', 'en']) {
  test('Справка о задаче совпадает с кнопками Qt и пределами чата и запуска, ' + language, async () => {
    const file = new URL('docs/grigdesk/guide/' + language + '/tasks.md', root);
    const locale = new URL('shared/i18n/assets/locales/' + language + '/qt.json', root);
    const guide = await readFile(file, 'utf8');
    const labels = JSON.parse(await readFile(locale, 'utf8'));

    for (const key of ['boardDiscuss', 'boardLaunch', 'boardDiscussion', 'routePreview', 'routeStart']) {
      assert.ok(guide.includes(labels[key]), key);
    }

    for (const limit of [DISCUSSION_LIMITS.description, DISCUSSION_LIMITS.comments,
      DISCUSSION_LIMITS.comment, TICKET_LIMITS.criteria, TICKET_LIMITS.criterion]) {
      const printed = limit.toLocaleString(language).replace(/\u00a0/g, ' ');

      assert.ok(guide.includes(printed), printed);
    }

    assert.doesNotMatch(guide, /tracker analyze|Оценить все|Evaluate all/);
  });
}
