import { marked } from 'marked';
import type { Token, Tokens } from 'marked';

import type { HelpArticle, HelpBundle } from '../../../shared/help/helpContracts.ts';
import { helpHref } from '../../../shared/help/helpLinks.ts';

const wrapping = new Map([
  ['paragraph', 'p'],
  ['list_item', 'li'],
  ['strong', 'strong'],
  ['em', 'em'],
  ['del', 'del'],
  ['blockquote', 'blockquote'],
]);

/**
 * Лексер экранирует текст для HTML. В текстовых узлах DOM эти последовательности
 * нужно вернуть к символам, сохраняя буквальными фрагменты HTML из статей.
 */
function text(value: string): string {
  const entities: Record<string, string> = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    '#39': "'",
  };

  return value.replace(/&(amp|lt|gt|quot|#39);/gu, (_, name: string) => entities[name]!);
}

/**
 * Таблица строится из отдельных ячеек. Разметку внутри них обрабатывает тот же
 * ограниченный набор элементов, что и у обычного абзаца.
 */
function table(token: Tokens.Table, append: (to: HTMLElement, tokens: Token[]) => void) {
  const element = document.createElement('table');

  for (const cells of [token.header, ...token.rows]) {
    const row = element.insertRow();

    for (const cell of cells) {
      const field = document.createElement(cell.header ? 'th' : 'td');

      append(field, cell.tokens);
      row.append(field);
    }
  }

  return element;
}

/**
 * Вставляем только поддержанные элементы руководства и проверенные ссылки.
 * HTML, изображения и неизвестные конструкции не создают активных элементов.
 */
export function renderArticle(bundle: HelpBundle, article: HelpArticle): DocumentFragment {
  const result = document.createDocumentFragment();

  /**
   * Лексер разбирает вложенные списки и выделения без HTML-парсера браузера.
   * У ссылки, которая не входит в разрешённый корпус, остаётся только подпись.
   */
  function append(parent: HTMLElement | DocumentFragment, tokens: Token[]) {
    for (const token of tokens) {
      const wrapper = wrapping.get(token.type);

      if (wrapper || token.type === 'heading') {
        const node = document.createElement(wrapper ?? 'h' + (token as Tokens.Heading).depth);

        append(node, (token as Tokens.Paragraph).tokens);
        parent.append(node);
      } else if (token.type === 'link') {
        const href = helpHref(bundle, article.id, token.href);

        if (!href) {
          append(parent, token.tokens ?? []);
          continue;
        }

        const link = document.createElement('a');

        link.href = href;

        if (href.startsWith('https://')) {
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
        }

        append(link, token.tokens ?? []);
        parent.append(link);
      } else if (token.type === 'list') {
        const list = document.createElement(token.ordered ? 'ol' : 'ul');

        if (token.ordered && typeof token.start === 'number') {
          list.setAttribute('start', String(token.start));
        }

        append(list, token.items);
        parent.append(list);
      } else if (token.type === 'table') {
        parent.append(table(token as Tokens.Table, append));
      } else if (token.type === 'code' || token.type === 'codespan') {
        const code = document.createElement('code');

        code.textContent = token.type === 'code' ? token.text : text(token.text);

        if (token.type === 'code') {
          const block = document.createElement('pre');

          block.append(code);
          parent.append(block);
        } else {
          parent.append(code);
        }
      } else if (token.type === 'br' || token.type === 'hr') {
        parent.append(document.createElement(token.type));
      } else if (token.type === 'text' && 'tokens' in token && token.tokens) {
        append(parent, token.tokens ?? []);
      } else if (token.type === 'text' || token.type === 'escape' || token.type === 'image') {
        parent.append(text(token.text));
      } else if (token.type === 'html') {
        parent.append(token.raw);
      }
    }
  }

  append(result, marked.lexer(article.markdown));

  return result;
}
