import { collectLicenses } from '../../server/scripts/sea/dependencies.mts';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { Window } from '../../server/node_modules/happy-dom/lib/index.js';
import { compileHelpSources } from '../../shared/node/helpSources.ts';
import { buildHelpSite } from '../../server/scripts/help/buildHelpSite.mts';
import vm from 'node:vm';
import { canonicalJson } from '../../shared/lib/canonicalJson.ts';
import { sha256 } from '../../shared/node/hash.ts';
import type { HelpBundle } from '../../shared/help/helpContracts.ts';
import { latestScript } from '../../server/scripts/help/buildHelpSite.mts';

test('HELP-W1: реальный static build содержит тот же корпус, штатные ссылки и license inputs', async (t) => {
  const root = path.resolve(import.meta.dirname, '../..');
  const output = await mkdtemp(path.join(os.tmpdir(), 'help-site-'));
  const corpus = await compileHelpSources(root, {
    version: '0.1.0', commit: 'c'.repeat(40)
  });
  const english = await compileHelpSources(root, {
    version: '0.1.0', commit: 'c'.repeat(40)
  }, 'en');

  t.after(() => rm(output, {
    recursive: true, force: true
  }));

  const packages = await buildHelpSite({
    sourceRoot: root,
    output,
    bundle: corpus,
    englishBundle: english,
  });
  const licenseStage = path.join(output, 'license-fixture');

  await mkdir(path.join(licenseStage, 'runtime/node'), { recursive: true });
  await mkdir(path.join(licenseStage, 'server/node_modules'), { recursive: true });
  await writeFile(path.join(licenseStage, 'runtime/node/LICENSE'), 'Node fixture license');

  const licenses = await collectLicenses(licenseStage, { extraPackages: packages });

  assert.ok(!licenses.packages.some((entry) => ['vue', 'vite'].includes(entry.name)));
  assert.ok(licenses.packages.some((entry) => entry.name === 'marked'));

  const actual = JSON.parse(await readFile(path.join(output, 'help.json'), 'utf8'));
  const html = await readFile(path.join(output, 'index.html'), 'utf8');

  assert.deepEqual(actual, corpus);
  assert.deepEqual(JSON.parse(await readFile(path.join(output, 'help.en.json'), 'utf8')), english);
  assert.match(html, /\.\/assets\//u);
  assert.doesNotMatch(html, /\/api\/help|web\/src|localhost|\.state/u);
  assert.ok(packages.some((file) => file.endsWith('/node_modules/marked')));
  await readFile(path.join(output, 'assets/reader.js'));
  await readFile(path.join(output, 'assets/reader.css'));

  const latest = await readFile(path.join(output, 'latest.js'), 'utf8');

  assert.match(latest, /api\/releases\/v1/u);
  assert.doesNotMatch(latest, /channel\.json/u);
});


test('HELP-READER: поиск и смена языка работают в файлах поставки без сервера', async (t) => {
  const sourceRoot = path.resolve(import.meta.dirname, '../..');
  const output = await mkdtemp(path.join(os.tmpdir(), 'help-reader-'));
  const identity = { version: '0.1.0', commit: 'c'.repeat(40) };
  const window = new Window({
    url: 'https://guide.test/index.html?locale=ru#/help/plugins',
    settings: {
      disableJavaScriptEvaluation: true,
      disableJavaScriptFileLoading: true,
      disableCSSFileLoading: true,
    },
  });

  t.after(() => window.happyDOM.close());
  t.after(() => rm(output, { recursive: true, force: true }));
  await buildHelpSite({
    sourceRoot,
    output,
    bundle: await compileHelpSources(sourceRoot, identity),
    englishBundle: await compileHelpSources(sourceRoot, identity, 'en'),
  });

  const { document, location, history, navigator, localStorage } = window;
  const html = await readFile(path.join(output, 'index.html'), 'utf8');
  const script = await readFile(path.join(output, 'assets/reader.js'), 'utf8');
  const resources = new Map<string, string>();
  const requests: string[] = [];

  for (const filename of ['help.json', 'help.en.json']) {
    resources.set('./' + filename, await readFile(path.join(output, filename), 'utf8'));
  }

  document.body.innerHTML = html.split('<body>')[1]!.split('</body>')[0]!;
  vm.runInNewContext(script, {
    window,
    document,
    location,
    history,
    navigator,
    localStorage,
    URL,
    URLSearchParams,
    TextEncoder,
    AbortSignal,
    fetch: async (url: string) => {
      requests.push(url);

      return {
        ok: resources.has(url),
        json: async () => JSON.parse(resources.get(url)!),
      };
    },
  });
  await setImmediate();
  assert.equal(document.querySelector('article h1')?.textContent, 'Плагины');

  const query = document.querySelector('input')!;

  query.value = 'artifacts-cleanup';
  query.dispatchEvent(new window.Event('input'));
  assert.equal(document.querySelector('#articles a')?.getAttribute('href'), '#/help/data-and-backups');
  location.hash = '#/help/data-and-backups';
  window.dispatchEvent(new window.Event('hashchange'));
  assert.match(document.querySelector('article')!.textContent, /grigdesk-ctl artifacts-cleanup --inventory/u);
  assert.ok(document.querySelectorAll('#headings a').length > 0);

  const language = document.querySelector('select')!;

  language.value = 'en';
  language.dispatchEvent(new window.Event('change'));
  await setImmediate();
  assert.equal(document.documentElement.lang, 'en');
  assert.equal(document.querySelector('article h1')?.textContent, 'Data and backups');
  assert.equal(location.hash, '#/help/data-and-backups');
  assert.equal(location.search, '?locale=en');
  assert.deepEqual(requests, ['./help.json', './help.en.json']);
});

test('HELP-READER-LATEST: redirect сохраняет locale/search/hash и выбирает подпись читателя', async () => {
  let redirected = '';
  const message = { textContent: '' };
  const calls: Array<{ url: string; credentials: string }> = [];

  await vm.runInNewContext(latestScript, {
    navigator: { language: 'de-DE' },
    document: { getElementById: () => message },
    localStorage: { getItem: () => null },
    URLSearchParams,
    AbortSignal,
    location: {
      pathname: '/help/latest.html',
      search: '?locale=en&reader=offline',
      hash: '#/help/chats#working-directory',
      replace: (value: string) => {
        redirected = value;
      },
    },
    fetch: async (url: string, options: { credentials: string }) => {
      calls.push({ url, credentials: options.credentials });

      return { ok: true, json: async () => ({
        format: 2,
        channel: 'release',
        latest: { payload: { version: '0.1.2' } },
      }) };
    },
  });
  assert.equal(redirected, './0.1.2/index.html?locale=en&reader=offline#/help/chats#working-directory');
  assert.match(message.textContent, /Opening/u);
  assert.deepEqual(calls, [{ url: '../api/releases/v1/release.json', credentials: 'omit' }]);
});


/**
 * EN фикстура сохраняет все id/file/routes реального каталога для проверки пары ресурсов.
 * Качество перевода проверяет S-L2; здесь важны подпись, локаль и побайтная доставка.
 */
function siteInput(sourceRoot: string, output: string, corpus: HelpBundle) {
  const { revision: _revision, ...content } = { ...corpus, locale: 'en' as const };
  const englishBundle = { ...content, revision: sha256(canonicalJson(content)) };

  return {
    sourceRoot,
    output,
    bundle: corpus,
    englishBundle,
  };
}

test('HELP-PACK-W1: реальная сборка reader содержит обе byte-identical пары и общие assets', async (t) => {
  const root = path.resolve(import.meta.dirname, '../..');
  const output = await mkdtemp(path.join(os.tmpdir(), 'help-site-en-'));
  const corpus = await compileHelpSources(root, { version: '0.1.0', commit: 'c'.repeat(40) });
  const input = siteInput(root, output, corpus);

  t.after(() => rm(output, { recursive: true, force: true }));
  await buildHelpSite(input);
  assert.ok((await readdir(output)).includes('help.en.json'), 'Сайт должен содержать отдельный EN ресурс');
  assert.equal(await readFile(path.join(output, 'help.en.json'), 'utf8'),
    JSON.stringify(input.englishBundle));
  assert.equal(await readFile(path.join(output, 'help.json'), 'utf8'), JSON.stringify(input.bundle));
});
