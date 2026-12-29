import { decodeHelpBundle, helpResourceFile } from '../../../shared/help/helpContracts.ts';
import type { HelpBundle, HelpLocale } from '../../../shared/help/helpContracts.ts';
import { queryHelp } from '../../../shared/help/helpQuery.ts';
import { renderArticle } from './article.ts';

declare const GUIDE_LABELS: Record<HelpLocale, Record<string, string>>;

const storageKey = 'grigdesk-help-language';
const language = document.querySelector<HTMLSelectElement>('#language')!;
const query = document.querySelector<HTMLInputElement>('#query')!;
const articles = document.querySelector<HTMLElement>('#articles')!;
const headings = document.querySelector<HTMLElement>('#headings')!;
const page = document.querySelector<HTMLElement>('article')!;
let bundle: HelpBundle | null = null;
let locale: HelpLocale = 'ru';
let generation = 0;

const label = (name: string) => GUIDE_LABELS[locale][name]!;
const valid = (value: string | null): value is string => ['ru', 'en', 'system'].includes(value ?? '');

/**
 * Параметр ссылки имеет приоритет над сохранённым языком сайта.
 * Недоступное хранилище не мешает чтению и выбору через URL.
 */
function preference(): string {
  const params = new URLSearchParams(location.search);
  const explicit = params.get('locale') ?? params.get('lang');

  if (valid(explicit)) {
    return explicit;
  }

  try {
    const saved = localStorage.getItem(storageKey);

    if (valid(saved)) {
      return saved;
    }
  } catch {
    // Браузер может запрещать локальное хранилище.
  }

  return 'system';
}

/**
 * Ссылка содержит стабильный идентификатор статьи и необязательный якорь.
 * Общий формат позволяет пользоваться историей и копировать адрес раздела.
 */
function link(hash: string, title: string) {
  const node = document.createElement('a');

  node.href = '#/help/' + hash;
  node.textContent = title;

  if (node.hash === location.hash || (!location.hash && hash === 'overview')) {
    node.setAttribute('aria-current', 'location');
  }

  return node;
}

/**
 * Для пустого запроса сохраняется редакционный порядок разделов.
 * Слова и ранжирование обрабатываются общим поиском из инструмента справки.
 */
function contents() {
  articles.replaceChildren();

  if (!bundle) {
    return;
  }

  const search = query.value.trim();
  const result = queryHelp(bundle, search ? { action: 'search', query: search } : { action: 'index' });
  let section = '';

  if (!('items' in result) || !result.items.length) {
    articles.textContent = label('helpNoResults');

    return;
  }

  for (const item of result.items) {
    if (!search && section !== item.section) {
      const title = document.createElement('strong');

      section = item.section;
      title.textContent = section;
      articles.append(title);
    }

    const entry = link(item.id, item.title);

    if ('fragment' in item && typeof item.fragment === 'string') {
      const snippet = document.createElement('small');

      snippet.textContent = item.fragment;
      entry.append(snippet);
    }

    articles.append(entry);
  }
}

/**
 * Текст якоря совпадает с прежними ссылками опубликованного руководства.
 * Одинаковые заголовки различаются порядковым номером внутри текущей статьи.
 */
function outline(id: string) {
  const used = new Map<string, number>();
  const title = document.createElement('strong');

  title.textContent = label('helpOnThisPage');
  headings.replaceChildren();

  for (const heading of page.querySelectorAll('h1,h2,h3,h4,h5,h6')) {
    const base = (heading.textContent ?? '').normalize('NFKC').toLocaleLowerCase('ru-RU')
      .replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/gu, '');
    const count = used.get(base) ?? 0;

    used.set(base, count + 1);
    heading.id = count ? base + '-' + count : base;

    if (heading.tagName === 'H2') {
      headings.append(link(id + '#' + heading.id, heading.textContent ?? ''));
    }
  }

  if (headings.childElementCount > 0) {
    headings.prepend(title);
  }
}

/**
 * Смену языка и переход по ссылке обрабатывает один маршрут.
 * Идентификатор и якорь из адресной строки не становятся CSS-селектором.
 */
function display() {
  if (!bundle) {
    return;
  }

  const match = /^#\/help\/([a-z][a-z0-9-]*)(?:#(.*))?$/u.exec(location.hash);
  const id = match?.[1] ?? 'overview';
  const article = bundle.articles.find((item) => item.id === id);

  contents();
  document.title = (article?.title ?? label('helpTitle')) + ' · GrigDesk';
  page.replaceChildren(article ? renderArticle(bundle, article) : label('helpArticleMissing'));
  outline(id);

  const anchor = [...page.querySelectorAll('[id]')].find((item) =>
    encodeURIComponent(item.id) === match?.[2]);

  if (anchor) {
    anchor.scrollIntoView();
  } else {
    window.scrollTo(0, 0);
  }
}

/**
 * Каждая загрузка относится ровно к одному выбранному языку.
 * Запоздавший ответ не заменит более свежий корпус и не скроет сообщение об ошибке.
 */
async function reload() {
  const request = ++generation;

  locale = language.value === 'en' || (language.value === 'system'
    && !navigator.language.toLowerCase().startsWith('ru')) ? 'en' : 'ru';
  bundle = null;
  document.documentElement.lang = locale;
  language.setAttribute('aria-label', label('helpLanguage'));
  language.options[0]!.textContent = label('system');
  query.placeholder = label('helpSearch');
  query.setAttribute('aria-label', query.placeholder);
  articles.setAttribute('aria-label', label('helpContents'));
  headings.setAttribute('aria-label', label('helpOnThisPage'));
  document.getElementById('title')!.textContent = label('helpTitle');
  document.getElementById('version')!.textContent = '';
  page.textContent = label('loading');
  headings.replaceChildren();
  contents();

  try {
    const response = await fetch('./' + helpResourceFile(locale), {
      credentials: 'omit',
      signal: AbortSignal.timeout(15000),
    });
    const data = decodeHelpBundle(await response.json());

    if (request !== generation) {
      return;
    }
    if (!response.ok || data.locale !== locale) {
      throw new Error('help_unavailable');
    }

    bundle = data;
    document.getElementById('version')!.textContent = label('helpVersion').replace('{version}', data.version);
    display();
  } catch {
    if (request === generation) {
      const retry = document.createElement('button');

      retry.textContent = label('helpRetry');
      retry.onclick = reload;
      page.replaceChildren(label('helpUnavailable') + ' ', retry);
    }
  }
}

language.value = preference();
language.onchange = () => {
  const url = new URL(location.href);

  url.searchParams.set('locale', language.value);
  history.replaceState(null, '', url);

  try {
    localStorage.setItem(storageKey, language.value);
  } catch {
    // В приватном режиме сохраняется выбор в адресной строке.
  }

  void reload();
};
query.oninput = contents;
window.addEventListener('hashchange', display);
void reload();
