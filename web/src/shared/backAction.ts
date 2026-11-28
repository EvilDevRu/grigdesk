import { closeTopLayer, setEscapeFallback } from '../ui.ts';

import { rootBackSteps } from './backSteps.ts';

interface BackRouter {
  options: { history: { state: { back?: unknown } } };
  back(): void;
}

declare global {
  interface Window {
    grigdeskBack?: () => boolean;
  }
}

/**
 * Системная кнопка сначала использует политику верхнего слоя, как Escape.
 * Затем закрываются внутренние экраны страниц (чат к списку на телефоне): их адрес
 * не меняется, и история маршрута о них ничего не знает. Переход по истории допустим
 * лишь при наличии предыдущего маршрута приложения. Escape без слоёв идёт тем же
 * внутренним шагам, чтобы клавиатура и системная кнопка не расходились.
 */
export function installBackAction(router: BackRouter, dismissConnections = () => false): () => void {
  const previous = window.grigdeskBack;

  window.grigdeskBack = () => {
    if (closeTopLayer(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))) {
      return true;
    }

    if (dismissConnections()) {
      return true;
    }

    if (rootBackSteps.run()) {
      return true;
    }

    if (!router.options.history.state.back) {
      return false;
    }

    router.back();

    return true;
  };

  const removeFallback = setEscapeFallback(() => rootBackSteps.run());

  return () => {
    window.grigdeskBack = previous;
    removeFallback();
  };
}
