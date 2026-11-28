export type BackStep = () => boolean;

export interface BackSteps {
  push(step: BackStep): () => void;
  run(): boolean;
}

/**
 * Создаёт LIFO-список внутренних шагов «Назад» одного контейнера навигации — страницы
 * или диалога. Шаг возвращает true, когда внутренний экран закрыт и переход по истории
 * маршрута не нужен: на телефоне «список ↔ чат» меняется без смены адреса, и системная
 * кнопка обязана вернуться к списку, а не туда, где человек был раньше.
 * Ошибка шага не передаёт то же нажатие соседнему шагу.
 */
export function createBackSteps(): BackSteps {
  const steps: BackStep[] = [];

  return {
    push(step) {
      steps.push(step);

      let active = true;

      return () => {
        if (!active) {
          return;
        }

        active = false;

        const index = steps.lastIndexOf(step);

        if (index >= 0) {
          steps.splice(index, 1);
        }
      };
    },

    /**
     * Обходит шаги от последнего зарегистрированного к первому: последним открытый
     * экран закрывается первым. Неактивный шаг пропускается, true останавливает обход.
     */
    run() {
      for (const step of [...steps].reverse()) {
        let handled: boolean;

        try {
          handled = step();
        } catch (error) {
          queueMicrotask(() => {
            throw error;
          });

          return true;
        }

        if (handled) {
          return true;
        }
      }

      return false;
    },
  };
}

// Корневой контейнер: страницы без собственного стека (диалога) регистрируют шаги сюда.
export const rootBackSteps: BackSteps = createBackSteps();
