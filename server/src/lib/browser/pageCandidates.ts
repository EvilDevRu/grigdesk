/**
 * Выполняется только внутри isolated world снимка. У обработчика фреймворка
 * может не быть DOM-атрибута. Курсор возле иконки даёт повод показать цель,
 * но не позволяет угадать её действие. Дерево страницы и код событий не выдаём.
 */
export const CANDIDATES_SOURCE = String.raw`
  const guards = new Map();
  const watchers = new Map();
  globalThis.__grigdeskBrowserCandidates?.dispose();
  globalThis.__grigdeskBrowserCandidates = {
    guards,
    dispose() {
      for (const watcher of watchers.values()) {
        watcher.observer.disconnect();
      }
    }
  };

  // При повторном использовании строки её узел может остаться подключённым.
  // Отслеживаем изменения внутри группы кнопок, включая текст соседней ссылки.
  function watchGroup(parent) {
    if (watchers.has(parent)) {
      return watchers.get(parent);
    }

    const group = { changed: false };
    const observer = new MutationObserver(() => {
      group.changed = true;
      observer.disconnect();
    });
    observer.observe(parent, {
      attributes: true,
      childList: true,
      characterData: true,
      subtree: true,
    });
    group.observer = observer;
    watchers.set(parent, group);
    return group;
  }

  // Считаем только видимые кнопки, отделяя их от потомков с унаследованным курсором.
  // Проверку повторяем перед вводом, чтобы не нажать всплывший над целью элемент.
  function available(node, rect) {
    if (!rect.width || !rect.height || rect.left < 0 || rect.top < 0
      || rect.right > innerWidth || rect.bottom > innerHeight
      || node.closest('[inert],[disabled],[hidden],[aria-disabled="true"],[aria-hidden="true"]')) {
      return false;
    }

    const style = getComputedStyle(node);

    if (style.visibility !== 'visible' || style.pointerEvents === 'none') {
      return false;
    }

    if (!node.hasAttribute('onclick') && (style.cursor !== 'pointer'
      || getComputedStyle(node.parentElement).cursor === 'pointer')) {
      return false;
    }

    for (let ancestor = node; ancestor; ancestor = ancestor.parentElement) {
      if (getComputedStyle(ancestor).opacity === '0') {
        return false;
      }
    }

    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);

    return Boolean(hit && node.contains(hit));
  }

  // Ищем лишь кнопкоподобные узлы с явным признаком или собственной иконкой.
  // Лимит измерений отдельный, чтобы длинная таблица не задерживала снимок.
  // Расходуют его только измеренные кнопки: иконки внутри ролей и контролов,
  // как и повторные hint'ы того же узла, измерений не требуют и не считаются.
  // Отдельный предел уникальных узлов останавливает враждебную страницу.
  function addCandidates() {
    const hints = document.querySelectorAll(
      'div > svg,span > svg,div > img,span > img,'
      + ':is(div,span):is([onclick],[aria-label],[title],[tabindex],'
      + '[class~="cursor-pointer"],[style*="cursor"])'
    );
    const controls = controlSelector + ',label,summary,[role="checkbox"],[role="switch"],[role="link"]';
    const seen = new Set();
    let measured = 0;

    for (const hint of hints) {
      const node = hint.matches('svg,img') ? hint.parentElement : hint;
      if (!node?.parentElement || seen.has(node)) {
        continue;
      }

      seen.add(node);
      if (elements.length >= 200 || guards.size >= 50 || seen.size > 5000) {
        truncated = true;
        break;
      }
      if (node.matches('[role]') || node.closest(controls) || node.querySelector(controls)) {
        continue;
      }
      if (measured >= 1000) {
        truncated = true;
        break;
      }

      measured += 1;
      const rect = node.getBoundingClientRect();
      if (!available(node, rect)) {
        continue;
      }

      const parent = node.parentElement;
      const group = watchGroup(parent);

      guards.set(node, () => {
        if (group.observer.takeRecords().length) {
          group.changed = true;
          group.observer.disconnect();
        }

        const now = node.getBoundingClientRect();

        return !group.changed && parent === node.parentElement
          && ['left', 'top', 'width', 'height'].every(key => now[key] === rect[key])
          && available(node, now);
      });
      append(node, true);
    }
  }
  addCandidates();
`;
