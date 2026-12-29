process.env.NODE_ENV = 'test';

import assert from 'node:assert/strict';
import { after, test, type TestContext } from 'node:test';

import { DEFAULT_STORAGE_POLICY } from '../../shared/runtime/storageCleanup.ts';
import { compileVue, webFile } from './helpers/compile-vue.js';
import { createUiBrowser } from './helpers/ui-components.js';

const root = '/api/system/storage';
const project = root + '/projects/demo';
const gib = 1024 ** 3;
const browser = await createUiBrowser();
const { mount, flushPromises }: typeof import('../../web/node_modules/@vue/test-utils') = await import(
  new URL('../../web/node_modules/@vue/test-utils/dist/vue-test-utils.esm-bundler.mjs', import.meta.url).href
);
const Dialog = await compileVue(webFile('src/shared/layout/ProjectStorageDialog.vue'), { stubs: {
  '../apiClient.ts': `
    export class ApiError extends Error {}
    export const api = {
      get: (...args) => globalThis.__storageTest.get(...args),
      post: (...args) => globalThis.__storageTest.post(...args),
    };
  `,
} });

after(async () => browser.close());

/**
 * Двойник HTTP отделяет просмотр от удаления. Серверный номер файла
 * намеренно не совпадает с его индексом на текущей странице.
 */
function apiFixture(grouped = false) {
  const calls: Array<{ url: string; data: Record<string, unknown> }> = [];
  let temporaryUnavailable = true;
  let deepDelay: Promise<void> | undefined;
  let releaseDeep: (() => void) | undefined;
  const settings = {
    id: 'demo',
    title: 'Демо',
    disk: { freeBytes: 12 * gib },
    reservedBytes: gib,
    projectReservedBytes: 0,
    interruptedRuns: grouped,
    limits: {
      ...grouped ? { policy: { ...DEFAULT_STORAGE_POLICY } } : {},
      revision: 3,
      reserveGiB: 6,
      projectGiB: 12,
      runGiB: 3,
    },
  };
  const usage = {
    id: 'demo',
    title: settings.title,
    bytes: 11 * gib,
    folders: 3,
    compared: true,
    grouped: false,
    indexedFiles: 12,
    copiedFiles: 1,
    copiedBytes: 2 * gib,
    totalRoots: 1,
    checkedRoots: 1,
    types: { models: 2 * gib, video: 9 * gib },
  };
  const operation = {
    id: 'preview-1',
    interrupted: false,
    kind: 'preview',
    status: 'done',
    project: usage,
    candidates: 2,
    bytes: 6 * gib,
    processed: 3,
    skipped: 1,
    errors: 0,
    expiresAt: Date.now() + 60_000,
  };
  const one = {
    path: 'run-one',
    status: 'candidate',
    bytes: 4 * gib,
    file: {
      id: 76,
      name: 'movie.mp4',
      finishedAt: Date.now(),
    },
  };
  const two = {
    path: 'run-two',
    status: 'candidate',
    bytes: 2 * gib,
    file: {
      id: 31,
      name: 'source.blend',
      finishedAt: Date.now(),
      copy: { name: 'saved.blend', repo: 'app' },
    },
  };
  const folders = [76, 31].map((id) => {
    const part = {
      files: 1,
      occupied: 3 * gib,
      reclaimable: gib,
    };

    return {
      status: 'candidate',
      path: 'run-' + id,
      run: {
        id,
        ...part,
        actions: ['remove', 'pin', 'temporary'],
        managed: true,
        title: 'Визуализация',
        chat: 2,
        chatBytes: 4 * gib,
        chatRuns: 2,
        finishedAt: Date.now(),
        parts: {
          results: part,
          temporary: part,
          cache: part,
          other: part,
        },
      },
    };
  });

  return {
    calls,
    settings,
    operation,
    delayNextDeep() {
      deepDelay = new Promise((resolve) => {
        releaseDeep = resolve;
      });
    },
    releaseDeep() {
      releaseDeep?.();
      releaseDeep = undefined;
    },
    /**
     * Фильтр применяется до нарезки страниц. Ответ после удаления возвращается
     * на тот же экран вместе с фактическим результатом серверной операции.
     */
    async get(url: string) {
      if (url === root) {
        return { inventory: { projects: [usage] } };
      }

      if (url === project) {
        return settings;
      }

      if (url.startsWith(project + '/folder?')) {
        const query = new URL(url, 'http://localhost').searchParams;
        const relative = query.get('relative');

        assert.equal(query.get('previewId'), operation.id);
        assert.equal(query.get('run'), '76');

        if (relative === 'tmp') {
          if (temporaryUnavailable) {
            temporaryUnavailable = false;

            throw new Error('Временная ошибка чтения папки');
          }

          return {
            path: '/demo/run-76/tmp',
            entries: [{ name: 'deep', directory: true }],
            next: null,
          };
        }

        if (relative === 'tmp/deep') {
          if (deepDelay) {
            const gate = deepDelay;

            deepDelay = undefined;
            await gate;
          }

          return {
            path: '/demo/run-76/tmp/deep',
            entries: [{
              name: 'file.bin',
              directory: false,
              bytes: 1024,
            }],
            next: null,
          };
        }

        return {
          path: '/demo/run-76',
          entries: [{ name: 'tmp', directory: true }],
          next: null,
        };
      }

      if (url.startsWith(root + '/operations/cleanup-1?')) {
        return {
          operation: {
            ...operation,
            id: 'cleanup-1',
            kind: 'cleanup',
          },
          rows: [],
          next: null,
        };
      }

      assert.ok(url.startsWith(root + '/operations/preview-1?'));

      if (usage.grouped) {
        return {
          operation,
          rows: operation.interrupted ? folders.map((row) => ({
            ...row,
            run: {
              ...row.run,
              actions: ['remove'],
              outcomeAt: row.run.finishedAt,
              finishedAt: null,
            },
          })) : folders,
          next: null,
        };
      }

      const { searchParams } = new URL(url, 'http://localhost');
      const view = searchParams.get('view');
      const first = searchParams.get('offset') === '0';
      const rows = view === 'issues' ? [] : view === 'copies' || !first ? [two] : [one];

      return {
        operation,
        rows,
        next: view === 'all' && first ? 1 : null,
      };
    },
    /**
     * Сохраняет ровно то, что отправил компонент. Для лимитов следующая
     * версия приходит с сервера, как при записи из второй вкладки.
     */
    async post(url: string, data: Record<string, unknown>) {
      calls.push({ url, data });

      if (url === project + '/previews') {
        operation.interrupted = data.interrupted === true;
        usage.grouped = !!data.grouped;
        usage.compared = data.compare !== false && !usage.grouped;
        usage.copiedFiles = usage.compared ? 1 : 0;
        usage.copiedBytes = usage.compared ? 2 * gib : 0;
      }

      if (url === project + '/estimate') {
        return {
          files: 2,
          occupied: 4 * gib,
          reclaimable: data.action === 'pin' ? 0 : 4 * gib,
        };
      }

      if (url === project + '/limits') {
        return { ...settings, limits: { ...data, revision: 4 } };
      }

      return { operationId: url === project + '/previews' ? 'preview-1' : 'cleanup-1' };
    },
  };
}

/**
 * Диалог переносится в body как в приложении. Используются реальные кнопки,
 * поля, переключатели и события формы, подменены только HTTP-ответы.
 */
async function setup(t: TestContext, grouped = false) {
  const server = apiFixture(grouped);

  Object.assign(globalThis, { __storageTest: server });
  browser.document.body.innerHTML = '<div id="mount"></div>';

  const wrapper = mount(Dialog, {
    attachTo: '#mount',
    props: { projectId: 'demo', stale: false },
    global: { stubs: { transition: false } },
  });

  t.after(() => {
    wrapper.unmount();
    Reflect.deleteProperty(globalThis, '__storageTest');
  });
  await flushPromises();

  const dialog = document.querySelector<HTMLElement>('[data-role="project-storage-dialog"]')!;
  const get = (selector: string) => dialog.querySelector<HTMLInputElement | HTMLButtonElement>(selector)!;

  /**
   * Каждая проверка нажимает доступный пользователю элемент и ждёт,
   * пока запрос и его отображение завершатся в том же диалоге.
   */
  const click = async (selector: string) => {
    const button = get(selector);

    assert.ok(button && !button.disabled, selector);
    button.click();
    await flushPromises();
  };

  return {
    wrapper,
    dialog,
    get,
    click,
    server,
    calls: server.calls,
  };
}

test('Хранилище проекта загружает метаданные и согласует все страницы перед удалением', async (t) => {
  const { get, click, calls, dialog, wrapper } = await setup(t);

  assert.equal(calls.length, 0);
  assert.match(dialog.textContent, /11 ГиБ/u);
  await click('[data-scan]');
  assert.deepEqual(calls, [{ url: project + '/previews', data: {} }]);
  assert.equal(get('[data-mode="safe"]').getAttribute('aria-pressed'), 'true');
  assert.match(get('.storage-total').textContent, /около 2 ГиБ/u);
  assert.equal(get('[data-delete]'), null);
  await click('[data-view="copies"]');
  assert.match(dialog.textContent, /app\/saved.blend/u);
  await click('[data-next]');
  assert.equal(get('[data-accept-loss]'), null);
  await wrapper.setProps({ stale: true });
  assert.equal(get('[data-delete]').disabled, true);
  await wrapper.setProps({ stale: false });
  await click('[data-delete]');
  assert.deepEqual(calls[1], {
    url: project + '/cleanups',
    data: { previewId: 'preview-1', mode: 'safe' },
  });
  assert.equal(wrapper.emitted('changed')?.length, 1);
  assert.match(dialog.textContent, /Уборка завершена/u);
});

test('быстрый просмотр исключает безопасную очистку до явной сверки', async (t) => {
  const { get, click, calls } = await setup(t);

  await click('[data-quick]');
  assert.deepEqual(calls[0], { url: project + '/previews', data: { compare: false } });
  assert.equal(get('[data-mode="selective"]').getAttribute('aria-pressed'), 'true');
  assert.equal(get('[data-mode="safe"]').disabled, true);
  assert.equal(get('[data-view="copies"]'), null);
  await click('[data-file="76"]');
  await click('[data-next]');
  assert.equal(get('[data-delete]').disabled, true);
  await click('[data-back]');
  await click('[data-scan]');
  assert.equal(get('[data-mode="safe"]').getAttribute('aria-pressed'), 'true');
  assert.equal(get('[data-mode="safe"]').disabled, false);
  assert.equal(get('[data-next]').disabled, false);
});

test('выбор хранит ID при смене фильтра, потерю копии нужно подтвердить повторно', async (t) => {
  const { get, click, calls, dialog } = await setup(t);

  await click('[data-scan]');
  await click('[data-mode="selective"]');
  assert.equal(get('[data-next]').disabled, true);
  await click('[data-file="76"]');
  await click('[data-view="copies"]');
  assert.equal(get('[data-file="76"]'), null);
  await click('[data-file="31"]');
  await click('[data-next]');
  assert.match(dialog.textContent, /movie.mp4/u);
  assert.match(dialog.textContent, /source.blend/u);
  assert.equal(get('[data-delete]').disabled, true);
  await click('[data-accept-loss]');
  assert.equal(get('[data-delete]').disabled, false);
  await click('[data-back]');
  await click('[data-file="31"]');
  await click('[data-next]');
  assert.equal(get('[data-delete]').disabled, true);
  await click('[data-accept-loss]');
  await click('[data-delete]');
  assert.deepEqual(calls[1], {
    url: project + '/cleanups',
    data: {
      previewId: 'preview-1',
      mode: 'selective',
      acceptLoss: true,
      fileIds: [76],
    },
  });
});

test('полная очистка подтверждается даже при просмотре пустой группы пропусков', async (t) => {
  const { get, click, calls, dialog } = await setup(t);

  await click('[data-scan]');
  await click('[data-mode="full"]');
  await click('[data-view="issues"]');
  assert.match(dialog.textContent, /По этому фильтру ничего нет/u);
  await click('[data-next]');
  assert.match(get('.storage-total').textContent, /Выбрано — 2 · около 6 ГиБ/u);
  assert.match(dialog.textContent, /Выбрано без подтверждённой копии — 1/u);
  assert.equal(get('[data-delete]').disabled, true);
  await click('[data-accept-loss]');
  await click('[data-delete]');
  assert.equal(calls[1]!.data.mode, 'full');
  assert.equal(calls[1]!.data.acceptLoss, true);
  assert.equal(calls[1]!.data.fileIds, undefined);
});

test('защита показывает дефицит квоты и сохраняет ограничения с версией', async (t) => {
  const { get, click, calls, dialog } = await setup(t);
  /**
   * Поле получает строковое значение из DOM. Число и проверку диапазона
   * формирует настоящий компонент ввода при событии от пользователя.
   */
  const change = async (amount: string) => {
    const input = get('[data-limit="runGiB"]');

    input.value = amount;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await flushPromises();
  };

  await click('[data-protection]');
  assert.match(dialog.textContent, /освободить ещё 2 ГиБ/u);
  assert.equal(get('[data-save-limits]').disabled, true);
  await change('14');
  assert.match(dialog.textContent, /превышает квоту/u);
  assert.equal(get('[data-save-limits]').disabled, true);
  await change('1');
  assert.equal(get('[data-save-limits]').disabled, false);
  await click('[data-save-limits]');
  assert.deepEqual(calls[0], {
    url: project + '/limits',
    data: {
      revision: 3,
      reserveGiB: 6,
      projectGiB: 12,
      runGiB: 1,
    },
  });
  assert.match(dialog.textContent, /Лимиты сохранены/u);
  await change('0');
  assert.doesNotMatch(dialog.textContent, /Лимиты сохранены/u);
});

test('группа чата открывает папку, согласует общие блоки и подтверждает только выбранную категорию',
  async (t) => {
    const { click, calls, dialog, get } = await setup(t, true);

    await click('[data-runs]');
    assert.deepEqual(calls[0], { url: project + '/previews', data: { grouped: true } });
    assert.equal(dialog.querySelectorAll('[data-chat]').length, 1);
    assert.match(dialog.textContent, /Визуализация/u);
    assert.equal(get('[data-mode="full"]'), null);
    await click('[data-browse="76"]');
    assert.match(get('[data-run-browser]').textContent, /demo\/run-76/u);
    await click('[data-all-shown]');
    assert.equal(get('[data-next]').disabled, false);
    await click('[data-action="temporary"]');
    assert.equal(get('[data-next]').disabled, true);
    await click('[data-mark-group="2"]');
    await click('[data-next]');

    const expected = {
      mode: 'runs',
      action: 'temporary',
      runIds: [76, 31],
      previewId: 'preview-1',
    };

    assert.deepEqual(calls[1], { url: project + '/estimate', data: expected });
    assert.match(get('[data-run-estimate]').textContent, /Освободится около 4 ГиБ/u);
    assert.equal(get('[data-delete]').disabled, true);
    await click('[data-accept-loss]');
    await click('[data-delete]');
    assert.deepEqual(calls[2], {
      url: project + '/cleanups',
      data: { ...expected, acceptLoss: true },
    });
  });

test('после ошибки просмотр повторяет запрос нужной подпапки и разрешает вернуться', async (t) => {
  const { click, get } = await setup(t, true);

  await click('[data-runs]');
  await click('[data-browse="76"]');
  await click('[data-folder="tmp"]');
  await click('[data-folder-retry]');
  assert.match(get('[data-run-browser]').textContent, /demo\/run-76\/tmp/u);
  await click('[data-up]');
  assert.ok(get('[data-folder="tmp"]'));
});

test('поздний ответ вложенной папки не подменяет переход на уровень выше', async (t) => {
  const { click, get, server } = await setup(t, true);

  await click('[data-runs]');
  await click('[data-browse="76"]');
  await click('[data-folder="tmp"]');
  await click('[data-folder-retry]');
  server.delayNextDeep();

  // Двойная активация в одном такте: перерисовка ещё не скрыла кнопки,
  // оба запроса уходят одновременно, и ответ вложенной папки приходит позже.
  get('[data-folder="deep"]').click();
  get('[data-up]').click();
  await flushPromises();
  server.releaseDeep();
  await flushPromises();

  assert.equal(get('.folder-name').textContent, '/demo/run-76');
  assert.doesNotMatch(get('[data-run-browser]').textContent, /file\.bin/u);
  assert.ok(get('[data-folder="tmp"]'));
});

test('закрепление использует ID запуска и не требует согласия на потерю данных', async (t) => {
  const { click, calls, get } = await setup(t, true);

  await click('[data-runs]');
  await click('[data-action="cache"]');
  assert.equal(get('[data-run="31"]').disabled, true);
  await click('[data-action="pin"]');
  await click('[data-run="31"]');
  await click('[data-next]');
  assert.equal(get('[data-accept-loss]'), null);
  assert.match(get('[data-delete]').textContent, /Закрепить/u);
  await click('[data-delete]');
  assert.deepEqual(calls[2]?.data, {
    previewId: 'preview-1',
    mode: 'runs',
    action: 'pin',
    runIds: [31],
  });
});

test('порог очистки требует более низкой цели и сохраняется с версией', async (t) => {
  const { click, calls, get, dialog } = await setup(t, true);

  await click('[data-protection]');

  const low = get('[data-limit="lowGiB"]');

  low.value = '80';
  low.dispatchEvent(new Event('input', { bubbles: true }));
  await flushPromises();
  assert.equal(get('[data-save-limits]').disabled, true);
  assert.match(dialog.textContent, /ниже порога/u);
  low.value = '55';
  low.dispatchEvent(new Event('input', { bubbles: true }));
  await flushPromises();
  await click('[data-automatic]');
  assert.equal(get('[data-limit="resultDays"]').disabled, true);
  assert.equal(get('[data-limit="warnGiB"]').disabled, false);
  await click('[data-save-limits]');
  assert.equal(calls[0]?.data.revision, 3);
  assert.deepEqual(calls[0]?.data.policy, {
    ...DEFAULT_STORAGE_POLICY,
    lowGiB: 55,
    enabled: false,
  });
});

test('прерванные запуски открываются отдельно, при смене режима выбор сбрасывается', async (t) => {
  const { click, calls, dialog, get } = await setup(t, true);

  await click('[data-runs]');
  await click('[data-action="temporary"]');
  await click('[data-all-shown]');
  await click('[data-interrupted]');
  assert.deepEqual(calls[1], { url: project + '/previews', data: { grouped: true, interrupted: true } });
  assert.equal(get('[data-action="temporary"]'), null);
  assert.equal(get('[data-action="pin"]'), null);
  assert.equal(get('[data-next]').disabled, true);
  assert.match(dialog.textContent, /Итог хода/u);
  assert.match(dialog.textContent, /не меньше часа/u);
  assert.doesNotMatch(dialog.textContent, /1970|завершённых запусков/u);

  await click('[data-run="31"]');
  await click('[data-next]');
  assert.equal(get('[data-delete]').disabled, true);
  assert.match(get('[data-confirmation]').textContent, /прерванных запусков/u);
  await click('[data-accept-loss]');
  await click('[data-delete]');
  assert.deepEqual(calls[3], {
    url: project + '/cleanups',
    data: {
      mode: 'runs',
      previewId: 'preview-1',
      action: 'remove',
      runIds: [31],
      acceptLoss: true,
    },
  });
});

test('без поддержки прерванных запусков видны только штатные действия', async (t) => {
  const { get } = await setup(t);

  assert.equal(get('[data-interrupted]'), null);
});
