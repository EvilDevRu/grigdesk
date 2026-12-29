import path from 'node:path';
import { copyFile, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';

import type { HelpBundle } from '../../../shared/help/helpContracts.ts';
import { verifyHelpBundle } from '../../../shared/node/helpSources.ts';

/**
 * Путь исходного модуля сопоставляется с корнем его npm-пакета только для лицензий.
 * В публичный сайт и payload список путей машины не записывается.
 */
function packageRoot(file: string): string | null {
  const clean = file.split('?', 1)[0] ?? '';
  const marker = '/node_modules/';
  const index = clean.lastIndexOf(marker);

  if (index < 0) {
    return null;
  }

  const prefix = clean.slice(0, index + marker.length);
  const parts = clean.slice(prefix.length).split('/');
  const name = parts[0]?.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];

  return name ? prefix + name : null;
}
/**
 * Сайт содержит только поиск и чтение статей. Все его файлы статические.
 * Корпус приходит из сборки сервера и больше не перечитывается из рабочего guide.
 */
export async function buildHelpSite(input: {
  sourceRoot: string;
  output: string;
  bundle: HelpBundle;
  englishBundle: HelpBundle;
}): Promise<string[]> {
  const bundle = verifyHelpBundle(input.bundle);
  const english = verifyHelpBundle(input.englishBundle);
  const entries = (corpus: HelpBundle) => corpus.articles.map(({ id, file, routes }) => ({
    id,
    file,
    routes
  }));

  if (bundle.locale !== 'ru' || english.locale !== 'en'
    || bundle.version !== english.version || bundle.commit !== english.commit
    || JSON.stringify(entries(bundle)) !== JSON.stringify(entries(english))) {
    throw new Error('help_release_mismatch');
  }

  const directory = path.join(input.sourceRoot, 'server/scripts/help');
  const assets = path.join(input.output, 'assets');
  const labels: Record<string, Record<string, string>> = {};

  for (const locale of ['ru', 'en']) {
    const file = path.join(input.sourceRoot, 'shared/i18n/assets/locales', locale, 'core.json');
    const strings = JSON.parse(await readFile(file, 'utf8')) as Record<string, string>;

    labels[locale] = Object.fromEntries(Object.entries(strings)
      .filter(([key]) => key.startsWith('help') || ['system', 'loading'].includes(key)));
  }

  await mkdir(assets, { recursive: true });

  const result = await build({
    absWorkingDir: input.sourceRoot,
    entryPoints: [path.join(directory, 'reader.ts')],
    bundle: true,
    platform: 'browser',
    target: 'es2022',
    minify: true,
    metafile: true,
    define: { GUIDE_LABELS: JSON.stringify(labels) },
    outfile: path.join(assets, 'reader.js'),
  });
  const roots = new Set<string>();

  for (const file of Object.keys(result.metafile.inputs)) {
    const root = packageRoot(path.resolve(input.sourceRoot, file));

    if (root) {
      roots.add(await realpath(root));
    }
  }

  await copyFile(path.join(directory, 'index.html'), path.join(input.output, 'index.html'));
  await copyFile(path.join(directory, 'reader.css'), path.join(assets, 'reader.css'));
  await writeFile(path.join(input.output, 'help.json'), JSON.stringify(input.bundle));
  await writeFile(path.join(input.output, 'help.en.json'), JSON.stringify(input.englishBundle));
  await writeFile(path.join(input.output, 'latest.html'), latestHtml);
  await writeFile(path.join(input.output, 'latest.js'), latestScript);

  return [...roots].sort();
}

export const latestHtml = '<!doctype html><html lang="ru"><meta charset="utf-8">'
  + '<meta name="viewport" content="width=device-width,initial-scale=1">'
  + '<title>GrigDesk Help</title><p id="message">GrigDesk Help</p><script src="./latest.js"></script></html>';
export const latestScript = `(() => {
  const valid = (value) => ['system', 'ru', 'en'].includes(value);
  const query = new URLSearchParams(location.search);
  let preference = query.get('locale') || query.get('lang');

  if (!valid(preference)) {
    try {
      preference = localStorage.getItem('grigdesk-help-language');
    } catch {
      // Без storage остаются URL и системный выбор.
    }
  }

  const english = preference === 'en' || (preference !== 'ru'
    && !navigator.language.toLowerCase().startsWith('ru'));

  const target = document.getElementById('message');
  target.textContent = english ? 'Opening the current guide…' : 'Открываем актуальное руководство…';
  const channel = location.pathname.endsWith('latest-dev.html') ? 'dev' : 'release';
  return fetch('../api/releases/v1/' + channel + '.json', {
    credentials: 'omit', signal: AbortSignal.timeout(10000)
  })
    .then((response) => { if (!response.ok) throw new Error('channel'); return response.json(); })
    .then((index) => {
      const version = index && index.latest && index.latest.payload && index.latest.payload.version;
      const stable = /^(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)$/;
      if (index.format !== 2 || index.channel !== channel || typeof version !== 'string'
        || !/^(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)(?:-dev\\.[0-9]+)?$/.test(version)
        || (channel === 'release' && !stable.test(version))) {
        throw new Error('version');
      }
      location.replace('./' + version + '/index.html' + location.search + location.hash);
    }).catch(() => {
      target.textContent = english ? 'Could not open the current guide. Try again later.'
        : 'Не удалось открыть актуальное руководство. Повторите позже.';
    });
})();`;
