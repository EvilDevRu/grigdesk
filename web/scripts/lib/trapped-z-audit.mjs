/**
 * Рантайм-аудит оси z: fixed/sticky элемент с z >= 10 обязан конкурировать в корневом
 * контексте. Предок с transform/filter/isolation/contain, сам being fixed/sticky,
 * либо positioned/grid-item предок с собственным z делают его z локальным —
 * поверхность «поймана» и проиграет teleported-слоям. Значения нормализуются
 * с fallback 'none'/'auto', чтобы выражение одинаково работало в Chrome и happy-dom.
 * Модуль — чистое строковое выражение без побочных эффектов: его импортируют
 * геометрический прогон и юнит-тест z-stack-audit на синтетическом DOM.
 */
export const TRAPPED_Z_AUDIT = `(() => {
  const errors = [];
  for (const element of document.querySelectorAll('body *')) {
    const style = getComputedStyle(element);
    const position = style.position || 'static';
    if (position !== 'fixed' && position !== 'sticky') {
      continue;
    }
    const z = Number.parseInt(style.zIndex || '', 10);
    if (!Number.isFinite(z) || z < 10) {
      continue;
    }
    let parent = element.parentElement;
    let trappedBy = '';
    while (parent && parent !== document.body && parent !== document.documentElement) {
      const parentStyle = getComputedStyle(parent);
      const grandStyle = parent.parentElement ? getComputedStyle(parent.parentElement) : null;
      const isGridOrFlexItem = Boolean(grandStyle) && /grid|flex/.test(grandStyle.display || '');
      const createsContext = (parentStyle.transform || 'none') !== 'none'
        || (parentStyle.translate || 'none') !== 'none'
        || (parentStyle.scale || 'none') !== 'none'
        || (parentStyle.rotate || 'none') !== 'none'
        || (parentStyle.filter || 'none') !== 'none'
        || (parentStyle.backdropFilter || 'none') !== 'none'
        || (parentStyle.perspective || 'none') !== 'none'
        || parentStyle.isolation === 'isolate'
        || parentStyle.position === 'fixed'
        || parentStyle.position === 'sticky'
        || /paint|layout|strict|content/.test(parentStyle.contain || '')
        || /transform|filter|perspective/.test(parentStyle.willChange || '')
        || (parentStyle.zIndex !== 'auto'
          && (parentStyle.position !== 'static' || isGridOrFlexItem));
      if (createsContext) {
        trappedBy = parent.tagName + '.' + String(parent.className).slice(0, 60);
        break;
      }
      parent = parent.parentElement;
    }
    if (trappedBy) {
      errors.push('trapped z ' + z + ': ' + (element.className || element.tagName)
        + ' внутри чужого stacking context ' + trappedBy);
    }
  }
  return errors;
})()`;
