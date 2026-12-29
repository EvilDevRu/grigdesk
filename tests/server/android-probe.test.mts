import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

import { createHelpService } from '../../server/src/lib/help/service.ts';
import { HELP_LOCALES } from '../../shared/help/helpContracts.ts';

const root = path.resolve(import.meta.dirname, '../..');

test('пробный сервер Android получает обе редакции справки без прочих документов', async (t) => {
  const runtime = await mkdtemp(path.join(tmpdir(), 'qt-probe-'));

  t.after(() => rm(runtime, { recursive: true, force: true }));
  await promisify(execFile)(process.execPath, ['tools/android/probe-apk/build-server-bundle.mts', runtime], {
    cwd: root,
  });

  const source = createHelpService({ root, kind: 'source' });
  const packaged = createHelpService({ root: runtime, kind: 'source' });
  const guide = path.join(runtime, 'docs/grigdesk/guide');

  assert.deepEqual((await readdir(guide)).sort(), [...HELP_LOCALES].sort());

  for (const locale of HELP_LOCALES) {
    const actual = await packaged.bundle(locale);

    assert.equal(actual.revision, (await source.bundle(locale)).revision);
    assert.ok(actual.articles.some(({ id }) => id === 'installation'));
  }
});
