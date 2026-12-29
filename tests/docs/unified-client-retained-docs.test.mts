import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('обе платформы используют одно дерево Qt и отдельные команды сборки', async () => {
  const overview = await readFile(
    new URL('../../docs/grigdesk/overview/unified-client.md', import.meta.url), 'utf8');
  const build = await readFile(
    new URL('../../docs/grigdesk/server/ctl-build.md', import.meta.url), 'utf8');

  for (const fact of ['qt-client.md#linux', 'qt-client.md#android', 'Qt Quick', '`client/`', 'build apk']) {
    assert.ok(overview.includes(fact), fact);
  }

  assert.doesNotMatch(build, /build web|web\/package\.json|WebView/);
  assert.doesNotMatch(overview, /WebView|Vite/);

  for (const fact of ['build qt', 'grigdesk-ctl open', 'bin/qt-client/grigdesk-qt', 'libgrigdesk_core.so']) {
    assert.ok(build.includes(fact), fact);
  }
});

test('выпуск Qt APK описывает проверку пакета, подпись и переход с прежнего Android', async () => {
  const release = await readFile(
    new URL('../../docs/grigdesk/mobile/release-check.md', import.meta.url), 'utf8');
  const transition = await readFile(
    new URL('../../docs/grigdesk/mobile/app-rename-transition.md', import.meta.url), 'utf8');

  assert.match(release, /tools\/mobile release/);
  assert.match(release, /apksigner/);
  assert.doesNotMatch(release, /:client:assembleRelease|android\/app\/build/);
  assert.match(transition, /local\.grigdesk\.qtpreview/);
  assert.match(transition, /local\.grigdesk\.mobile/);
  assert.match(transition, /grigdesk-mobile-release\.apk/);
});

test('проверка дистрибутива Qt связана с запуском интерфейса и версией комплекта', async () => {
  const checks = await readFile(
    new URL('../../docs/grigdesk/testing/unified-client-checks.md', import.meta.url), 'utf8');

  assert.match(checks, /ctest --test-dir/);
  assert.match(checks, /release-qt-build\.test\.mts/);
  assert.match(checks, /--grigdesk-release-probe/);
  assert.match(checks, /tests\/qt\/\*\.test\.mjs/);
});
