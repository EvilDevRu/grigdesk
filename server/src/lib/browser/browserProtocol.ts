import { MARK_SOURCE, stableBox, type BrowserFrame, type TargetBox } from './browserScreenshot.ts';
import { SNAPSHOT_SOURCE, DOM_ACT_SOURCE } from './pageSnapshot.ts';

type ProtocolMethod = 'Page.getFrameTree' | 'Page.createIsolatedWorld' | 'Input.dispatchMouseEvent'
  | 'Runtime.evaluate' | 'Runtime.callFunctionOn' | 'Runtime.releaseObject';

interface ProtocolResult {
  result?: { value?: unknown; objectId?: string };
  exceptionDetails?: unknown;
  frameTree?: { frame?: { id?: string } };
  executionContextId?: number;
}

type PageAction = {
  action: 'click' | 'fill' | 'scroll' | 'hover' | 'enter' | 'upload';
  ref: string;
  text?: string;
  deltaY?: number;
};

type DomReply = Partial<TargetBox> & {
  ok?: boolean;
  container?: boolean;
  code?: string;
  x?: number;
  y?: number;
};

/**
 * Точку определяет изолированный мир страницы. В аргументах инструмента
 * координат нет, неверный ответ не должен превращаться в клик по началу страницы.
 */
function pointOf(value: DomReply) {
  const { x, y } = value;

  if (typeof x !== 'number' || typeof y !== 'number'
    || !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0) {
    throw new Error('stale_element');
  }

  return { x, y };
}

/**
 * Ссылка на элемент принадлежит одному isolated world и одному наблюдению страницы.
 * Смена документа сбрасывает context до следующего успешного snapshot.
 */
export function createBrowserProtocol(port: {
  send(method: ProtocolMethod, params?: unknown): Promise<ProtocolResult>;
  epoch(): number;
  allowed(): boolean;
}) {
  let context = 0;
  let worldGlobal = '';
  let snapshotEpoch = 0;

  const check = () => {
    if (!port.allowed()) {
      throw new Error('access_revoked');
    }
  };

  /**
   * Ссылка на isolated-world global не удерживается после смены наблюдения.
   * Уничтоженный context допускает отказ release без восстановления прежних refs.
   */
  const release = () => {
    const previous = worldGlobal;

    context = 0;
    worldGlobal = '';
    snapshotEpoch = 0;

    if (previous) {
      void port.send('Runtime.releaseObject', { objectId: previous }).catch(() => undefined);
    }
  };

  /**
   * Пока нажатие не начиналось, смена документа требует нового снимка.
   * При отзыве доступа прежний владелец не получает сведений о новой странице.
   */
  function checkTarget(epoch: number) {
    check();

    if (!worldGlobal || snapshotEpoch !== epoch || epoch !== port.epoch()) {
      throw new Error('stale_page');
    }
  }

  /**
   * Отказ в выдаче команды остаётся отказом. После начала ввода потеря
   * подтверждения означает неопределённый результат, слепой повтор опасен.
   */
  function inputFailed(error: unknown, pressed = false): never {
    check();

    const code = error instanceof Error ? error.message : '';

    if (code === 'access_revoked' || code === 'browser_access_denied' || code === 'browser_run_stale'
      || (!pressed && code === 'stale_page')) {
      throw error;
    }

    throw new Error('outcome_unknown');
  }

  /**
   * При каждом обращении используем ссылку из последнего снимка. Повторный
   * поиск цели после движения мыши только читает геометрию, без прокрутки и клика.
   */
  async function inPage(payload: PageAction, phase?: 'verify' | 'container' | 'mark') {
    const epoch = snapshotEpoch;

    checkTarget(epoch);

    const locating = payload.action === 'hover' || (payload.action === 'click' && phase !== 'container');
    let result: ProtocolResult;

    try {
      result = await port.send('Runtime.callFunctionOn', {
        objectId: worldGlobal,
        functionDeclaration: DOM_ACT_SOURCE,
        arguments: [{ value: phase ? { ...payload, phase } : payload }],
        returnByValue: true,
      });
    } catch (error) {
      if (locating) {
        checkTarget(epoch);

        throw error;
      }

      inputFailed(error);
    }

    if (locating) {
      checkTarget(epoch);
    } else {
      check();
    }

    const value = result.result?.value as DomReply | undefined;

    if (result.exceptionDetails || typeof value?.ok !== 'boolean') {
      throw new Error(locating ? 'stale_element' : 'outcome_unknown');
    }

    if (!value.ok) {
      throw new Error(value.code && /^[a-z_]+$/u.test(value.code) ? value.code : 'stale_element');
    }

    return value;
  }

  /**
   * Команда подтверждает доставку клика. Смена страницы на том же сайте требует
   * нового снимка, а отзыв прав лишает прежнего владельца и этого подтверждения.
   */
  function clickResult(epoch: number) {
    check();

    return epoch === port.epoch() ? { ok: true } : { ok: true, navigated: true };
  }

  /**
   * Переход на mousePressed может уже запустить действие. Отпускать кнопку в новом
   * документе нельзя. После подтверждённого mouseReleased сообщаем о смене страницы.
   */
  async function press(point: { x: number; y: number }, epoch: number) {
    const button = {
      ...point,
      button: 'left',
      clickCount: 1,
    };

    try {
      await port.send('Input.dispatchMouseEvent', {
        ...button,
        type: 'mousePressed',
        buttons: 1,
      });
    } catch (error) {
      inputFailed(error);
    }

    check();

    if (epoch !== port.epoch()) {
      throw new Error('outcome_unknown');
    }

    try {
      await port.send('Input.dispatchMouseEvent', {
        ...button,
        type: 'mouseReleased',
        buttons: 0,
      });
    } catch (error) {
      inputFailed(error, true);
    }

    return clickResult(epoch);
  }

  return {
    reset() {
      release();
    },
    /**
     * Snapshot строится в мире расширения, а не в JS-контексте сайта.
     * Каждое ожидание завершается проверкой текущей эпохи перед публикацией refs.
     */
    async snapshot() {
      check();
      release();

      const epoch = port.epoch();
      const frame = await port.send('Page.getFrameTree');
      const frameId = frame.frameTree?.frame?.id;

      if (!frameId) {
        throw new Error('browser_frame_missing');
      }

      const world = await port.send('Page.createIsolatedWorld', {
        frameId,
        worldName: 'grigdesk-browser',
        grantUniveralAccess: false,
      });

      context = Number(world.executionContextId);

      if (!context || epoch !== port.epoch()) {
        throw new Error('stale_page');
      }

      const global = await port.send('Runtime.evaluate', {
        expression: 'globalThis',
        contextId: context,
        returnByValue: false,
      });

      worldGlobal = global.result?.objectId ?? '';

      const value = await port.send('Runtime.evaluate', {
        expression: SNAPSHOT_SOURCE,
        contextId: context,
        returnByValue: true,
      });

      check();

      if (value.exceptionDetails || epoch !== port.epoch() || !worldGlobal) {
        throw new Error('stale_page');
      }

      snapshotEpoch = epoch;

      return {
        ...(value.result?.value as object),
        pageEpoch: epoch,
        untrusted: true
      };
    },
    /**
     * Только чтение геометрии, без прокрутки и событий ввода. Проверки вокруг
     * захвата исключают перенос рамки на кадр следующей страницы.
     */
    async markedScreenshot(epoch: number, ref: string, capture: () => Promise<BrowserFrame>) {
      checkTarget(epoch);

      const target = { action: 'hover', ref } as const;
      const before = await inPage(target, 'mark');
      const frame = await capture();

      checkTarget(epoch);

      const after = await inPage(target, 'mark');
      const box = stableBox(before, after, frame);
      const result = await port.send('Runtime.callFunctionOn', {
        objectId: worldGlobal,
        functionDeclaration: MARK_SOURCE,
        arguments: [{ value: frame }, { value: box }, { value: ref }],
        returnByValue: true,
        awaitPromise: true,
      });

      checkTarget(epoch);

      const data = result.result?.value;

      if (result.exceptionDetails || typeof data !== 'string' || !data) {
        throw new Error('browser_capture_failed');
      }

      return { data };
    },
    /**
     * Движение мыши может открыть меню поверх кнопки. Перед нажатием снова
     * находим тот же узел в той же точке. Новая цель требует нового снимка.
     */
    async act(payload: PageAction) {
      const epoch = snapshotEpoch;
      const value = await inPage(payload);

      if (payload.action !== 'hover' && payload.action !== 'click') {
        check();

        if (epoch !== port.epoch()) {
          throw new Error('outcome_unknown');
        }

        return { ok: true };
      }

      checkTarget(epoch);

      if (payload.action === 'click' && value.container) {
        await inPage(payload, 'container');

        return clickResult(epoch);
      }

      const point = pointOf(value);

      try {
        await port.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
      } finally {
        checkTarget(epoch);
      }

      if (payload.action === 'hover') {
        return { ok: true };
      }

      const current = pointOf(await inPage(payload, 'verify'));

      checkTarget(epoch);

      if (current.x !== point.x || current.y !== point.y) {
        throw new Error('stale_element');
      }

      return press(point, epoch);
    },
  };
}
