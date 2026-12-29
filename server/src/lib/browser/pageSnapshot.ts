export const SNAPSHOT_SOURCE = String.raw`(() => {
  const nodes = new Map();
  const elements = [];
  // Кастомные дропдауны строят пункты на ARIA-ролях без тегов ссылки или кнопки:
  // без них агент видит меню только текстом и не может выбрать пункт окна/частоты.
  const candidates = document.querySelectorAll(
    'a,button,input,textarea,select,[role="button"],[role="option"],[role="menuitem"],'
    + '[role="menuitemcheckbox"],[role="menuitemradio"],[contenteditable="true"]'
  );
  for (const node of candidates) {
    if (elements.length >= 200) break;
    const rect = node.getBoundingClientRect();
    const style = getComputedStyle(node);
    if (!rect.width || !rect.height || style.visibility === 'hidden' || style.display === 'none') continue;
    const ref = 'e' + (elements.length + 1);
    nodes.set(ref, node);
    const label = node.getAttribute('aria-label') || node.labels?.[0]?.innerText
      || node.innerText || node.getAttribute('placeholder') || '';
    elements.push({
      ref, tag: node.tagName.toLowerCase(),
      role: node.getAttribute('role') || '', name: label.slice(0, 300),
      disabled: Boolean(node.disabled), password: node.type === 'password'
    });
  }
  globalThis.__grigdeskBrowserNodes = nodes;
  const text = document.body?.innerText || '';
  return { text: text.slice(0, 24000), truncated: text.length > 24000, elements };
})()`;

export const DOM_ACT_SOURCE = String.raw`function(payload) {
  if (payload.action === 'scroll') {
    window.scrollBy(0, Math.max(-2000, Math.min(2000, payload.deltaY || 0)));
    return { ok: true };
  }

  const node = globalThis.__grigdeskBrowserNodes?.get(payload.ref);
  if (!node || !node.isConnected || node.disabled) return { ok: false, code: 'stale_element' };

  node.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });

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

  if (typeof node.click === 'function') {
    node.click();
  } else {
    // SVG-узлы графа принимают DOM-событие, но не имеют метода HTMLElement.click.
    node.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true }));
  }

  return { ok: true };
}`;
