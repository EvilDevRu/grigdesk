import { CANDIDATES_SOURCE } from './pageCandidates.ts';

export const SNAPSHOT_SOURCE = String.raw`(() => {
  const nodes = new Map();
  const elements = [];
  let truncated = false;
  // Кастомные дропдауны строят пункты на ARIA-ролях без тегов ссылки или кнопки:
  // без них агент видит меню только текстом и не может выбрать пункт окна/частоты.
  // Сначала оставляем место обычным кнопкам и полям, даже если в таблице сотни ячеек.
  const controlSelector = 'a,button,input,textarea,select,[role="button"],[role="option"],[role="menuitem"],'
    + '[role="menuitemcheckbox"],[role="menuitemradio"],[role="combobox"],[contenteditable="true"]';

  // Общая нумерация не зависит от того, как найден элемент.
  // Узлы и их проверки остаются только в изолированном мире.
  function append(node, candidate = false) {
    const rect = node.getBoundingClientRect();
    const style = getComputedStyle(node);
    const file = node.tagName === 'INPUT' && node.type === 'file';
    const hidden = !rect.width || !rect.height || style.visibility === 'hidden' || style.display === 'none';
    if (hidden && !file) return;
    const ref = 'e' + (elements.length + 1);
    nodes.set(ref, node);
    const label = node.getAttribute('aria-label') || node.labels?.[0]?.innerText
      || node.innerText || node.getAttribute('placeholder')
      || (candidate && (node.title || node.querySelector('svg title')?.textContent
        || node.querySelector('img')?.alt)) || '';
    // Виртуальная таблица переставляет строки визуально, оставляя прежний порядок узлов DOM.
    // Сохраняем подсказки самой таблицы. В нумерацию ARIA могут входить строки заголовка.
    const role = node.getAttribute('role') || '';
    const sort = role === 'columnheader' ? node.getAttribute('aria-sort') : null;
    const row = role === 'gridcell'
      ? node.getAttribute('aria-rowindex') ?? node.closest('[role="row"]')?.getAttribute('aria-rowindex')
      : null;

    elements.push({
      ref, tag: node.tagName.toLowerCase(),
      role, name: label.slice(0, 300),
      ...(candidate ? { candidate: true } : {}),
      ...(['none', 'ascending', 'descending', 'other'].includes(sort) ? { ariaSort: sort } : {}),
      ...(/^[1-9][0-9]{0,8}$/.test(row) ? { ariaRowIndex: Number(row) } : {}),
      disabled: Boolean(node.disabled), password: node.type === 'password',
      ...(file ? { type: 'file', hidden, accept: node.accept.slice(0, 100) } : {})
    });
  }
  function collect(selector) {
    for (const node of document.querySelectorAll(selector)) {
      if (elements.length >= 200) {
        truncated = true;
        break;
      }
      append(node);
    }
  }
  collect(controlSelector);
  ${CANDIDATES_SOURCE}
  collect('[role="columnheader"],[role="gridcell"]');
  globalThis.__grigdeskBrowserNodes = nodes;
  const text = document.body?.innerText || '';
  return { text: text.slice(0, 24000), truncated: truncated || text.length > 24000, elements };
})()`;

export const DOM_ACT_SOURCE = String.raw`function(payload) {
  if (payload.action === 'scroll') {
    window.scrollBy(0, Math.max(-2000, Math.min(2000, payload.deltaY || 0)));
    return { ok: true };
  }

  const node = globalThis.__grigdeskBrowserNodes?.get(payload.ref);
  if (!node || !node.isConnected || node.disabled) return { ok: false, code: 'stale_element' };
  const guard = globalThis.__grigdeskBrowserCandidates?.guards.get(node);
  if (guard && !guard()) {
    return { ok: false, code: 'stale_element' };
  }

  // Файл создаётся в памяти вкладки. Пути и содержимое файлов на машине недоступны.
  if (payload.action === 'upload') {
    if (node.tagName !== 'INPUT' || node.type !== 'file' || node.webkitdirectory) {
      return { ok: false, code: 'invalid_fill' };
    }
    const transfer = new DataTransfer();
    transfer.items.add(new File([payload.text], 'test.csv', { type: 'text/csv' }));
    node.files = transfer.files;
    node.dispatchEvent(new Event('input', { bubbles: true }));
    node.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true };
  }

  if (node.tagName === 'INPUT' && node.type === 'file') return { ok: false, code: 'invalid_fill' };
  if (!payload.phase && !guard) {
    node.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  }

  if (payload.action === 'hover' || payload.action === 'click') {
    const rect = node.getBoundingClientRect();
    const left = Math.max(0, rect.left);
    const top = Math.max(0, rect.top);
    const right = Math.min(innerWidth, rect.right);
    const bottom = Math.min(innerHeight, rect.bottom);

    if (left >= right || top >= bottom) return { ok: false, code: 'stale_element' };

    const x = (left + right) / 2;
    const y = (top + bottom) / 2;
    const hit = document.elementFromPoint(x, y);

    if (!hit || !node.contains(hit)) return { ok: false, code: 'stale_element' };
    if (payload.phase === 'mark') {
      return {
        ok: true,
        left,
        top,
        right,
        bottom,
      };
    }
    if (payload.action === 'hover') return { ok: true, x, y };

    if (node.matches(':disabled') || node.closest('[inert],[aria-disabled="true"]')) {
      return { ok: false, code: 'stale_element' };
    }

    // Вложенная кнопка, флажок или меню требуют своей ссылки. В таблице клик по самой
    // ячейке или заголовку должен сохранить цель, даже когда в центре находится управление.
    const role = node.getAttribute('role');
    const control = hit.closest(
      'a,button,input,textarea,select,label,summary,[contenteditable="true"],[aria-haspopup],'
      + '[role="button"],[role="checkbox"],[role="combobox"],[role="switch"],[role="link"],'
      + '[role="option"],[role="menuitem"],[role="menuitemcheckbox"],[role="menuitemradio"]'
    );
    let nested = control && control !== node && node.contains(control);
    for (let child = hit; child && child !== node; child = child.parentElement) {
      if (globalThis.__grigdeskBrowserCandidates?.guards.has(child)) {
        nested = true;
        break;
      }
    }
    const owner = role === 'columnheader' && hit.closest(
      '[tabindex],[aria-hidden="true"],[aria-disabled="true"],'
      + '[role]:not([role="presentation"]):not([role="none"])'
    );
    const container = hit !== node
      && (role === 'gridcell' || (role === 'columnheader' && (nested || owner !== node)));

    if (payload.phase === 'container') {
      if (!container || typeof node.click !== 'function') {
        return { ok: false, code: 'stale_element' };
      }

      node.click();
      return { ok: true };
    }

    if (container && !payload.phase) {
      return { ok: true, container: true };
    }

    if (nested || container) {
      return { ok: false, code: 'stale_element' };
    }

    return { ok: true, x, y };
  }

  if (payload.action === 'enter') {
    const textTypes = ['text', 'search', 'email', 'url', 'tel', 'number'];
    if (!node.isContentEditable && node.tagName !== 'TEXTAREA'
      && !(node.tagName === 'INPUT' && textTypes.includes(node.type))) {
      return { ok: false, code: 'invalid_fill' };
    }
    node.focus();
    if (document.activeElement !== node) return { ok: false, code: 'stale_element' };
    for (const type of ['keydown', 'keyup']) {
      if (!node.isConnected) break;
      node.dispatchEvent(new KeyboardEvent(type, {
        key: 'Enter', code: 'Enter', bubbles: true, cancelable: true, composed: true
      }));
    }
    return { ok: true };
  }

  if (payload.action === 'fill') {
    const editable = (node.tagName === 'INPUT' && !['checkbox', 'radio', 'file', 'submit', 'button']
      .includes(node.type) && !node.readOnly)
      || (node.tagName === 'TEXTAREA' && !node.readOnly) || node.isContentEditable;

    if (!editable && node.tagName !== 'SELECT') return { ok: false, code: 'invalid_fill' };

    if (node.tagName === 'SELECT') {
      const option = Array.from(node.options)
        .find((item) => item.value === payload.text || item.text === payload.text);

      if (!option) return { ok: false, code: 'invalid_fill' };

      node.value = option.value;
      node.dispatchEvent(new Event('input', { bubbles: true }));
      node.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true };
    }

    node.focus();
    document.execCommand('selectAll');
    document.execCommand('insertText', false, payload.text);
    return { ok: true };
  }

  return { ok: false, code: 'stale_element' };
}`;
