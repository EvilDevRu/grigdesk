import assert from 'node:assert/strict';
import test from 'node:test';

import {
  addAfter, loopDraft, nodeAt, seedDraft,
} from '../fixtures/routes-stage-wizard.mjs';
import { validateRoute } from '../../server/src/modules/routes/schema.ts';
import { compileModule, webFile } from './helpers/compile-vue.js';

const commands = await compileModule(webFile('src/views/routes/routeCommands.ts'));

/**
 * Проверяет runtime-схему, а не только список ошибок клиентской операции.
 * Полные promptFiles взяты из получившегося документа, чужие маршруты не исправляются.
 */
function assertValid(draft) {
  const entry = draft.routes.feature;

  assert.doesNotThrow(() => validateRoute(entry.route, {
    profile: 'sample',
    routeId: 'feature',
    promptFiles: Object.keys(entry.prompts),
  }));
}

/**
 * Невозможная вставка должна сохранить тот же снимок и объяснить отказ.
 * Одной блокировки карточки недостаточно: прямой вызов тоже защищает документ.
 */
function assertRefused(result, draft) {
  assert.deepEqual(result.draft, draft);
  assert.equal(result.createdNodeIds.length, 0);
  assert.ok(result.issues.some((issue) => typeof issue.message === 'string' && issue.message.length > 0));
}

test('Вставка сшивает done и пересчитывает все возвраты', async () => {
  const drafts = await Promise.all([seedDraft(), seedDraft()]);

  // Успешный переход обходит соседей, но skipped оставляет их достижимыми.
  // Проверяем оба входа до операции: вставка не должна чинить чужой невалидный маршрут.
  nodeAt(drafts[1], 'build').on.done = { next: 'audit' };
  nodeAt(drafts[1], 'build').on.skipped = { next: 'verify' };

  for (const draft of drafts) {
    assertValid(draft);
  }

  for (const draft of drafts) {
    const before = structuredClone(draft);
    const successor = nodeAt(draft, 'build').on.done;
    const result = addAfter(commands, draft, 'build', {
      executor: 'agent',
      work: 'Проверь результат',
      returnTargetId: 'build',
    });
    const id = result.createdNodeIds[0];

    assert.deepEqual(result.issues, []);
    assert.deepEqual(nodeAt(result.draft, 'build').on.done, { next: id });
    assert.deepEqual(nodeAt(result.draft, id).on.done, successor);
    assert.deepEqual(nodeAt(result.draft, 'build').on.skipped, nodeAt(before, 'build').on.skipped);

    const order = [...result.draft.routes.feature.route.sequence.main, 'ship'];

    for (const node of result.draft.routes.feature.route.nodes) {
      for (const action of [...Object.values(node.on ?? {}), ...Object.values(node.onFailure ?? {})]) {
        if (action?.rewind) {
          const reset = order.slice(order.indexOf(action.rewind), order.indexOf(node.id) + 1);

          assert.deepEqual(action.reset, reset);
        }
      }
    }

    assert.deepEqual(nodeAt(result.draft, id).onFailure.build, { rewind: 'build', reset: ['build', id] });
    assert.deepEqual(nodeAt(result.draft, id).onFailure.human, { stop: 'human' });
    assert.deepEqual(nodeAt(result.draft, id).onFailure.environment, { stop: 'human' });
    assert.deepEqual(result.draft.routes.small, before.routes.small);
    assert.deepEqual(result.draft.routes.debug, before.routes.debug);
    assert.deepEqual(result.draft.bootstrap, before.bootstrap);

    for (const [file, bytes] of Object.entries(before.routes.feature.prompts)) {
      assert.equal(result.draft.routes.feature.prompts[file], bytes, file);
    }

    assert.deepEqual(draft, before);
    assertValid(result.draft);
  }
});

test('Вставка после решения использует approved', async () => {
  const draft = await seedDraft({ minimal: true });
  const rejected = structuredClone(nodeAt(draft, 'gate_accept').on.rejected);
  const result = addAfter(commands, draft, 'gate_accept', {
    executor: 'gate',
    work: 'Можно продолжать?',
  });
  const id = result.createdNodeIds[0];

  assert.deepEqual(result.issues, []);
  assert.deepEqual(nodeAt(result.draft, 'gate_accept').on.approved, { next: id });
  assert.deepEqual(nodeAt(result.draft, 'gate_accept').on.rejected, rejected);
  assert.deepEqual(nodeAt(result.draft, id).on.approved, { next: 'ship' });
  assertValid(result.draft);

  const terminal = await seedDraft({ minimal: true });

  nodeAt(terminal, 'build').on.done = { stop: 'done' };

  const stopped = addAfter(commands, terminal, 'build', { executor: 'agent', work: 'Проверка' });

  assert.deepEqual(stopped.issues, []);
  assert.deepEqual(nodeAt(stopped.draft, stopped.createdNodeIds[0]).on.done, { stop: 'done' });
});

test('Вставка защищает сдачу и пару цикла', async () => {
  const draft = loopDraft(await seedDraft({ minimal: true }));

  assertValid(draft);

  const stage = { executor: 'agent', work: 'Проверка' };

  for (const [afterId, code] of [['ship', 'after_delivery'], ['worker', 'loop_pair']]) {
    const result = addAfter(commands, draft, afterId, stage);

    assertRefused(result, draft);
    assert.equal(result.issues[0].code, code);
  }

  assertRefused(addAfter(commands, draft, 'lead', { ...stage, returnTargetId: 'worker' }), draft);

  const result = addAfter(commands, draft, 'lead', stage);

  assert.deepEqual(result.issues, []);
  assert.equal(result.draft.routes.feature.route.entry, 'lead');
  assert.deepEqual(nodeAt(result.draft, 'worker'), nodeAt(draft, 'worker'));
  assert.deepEqual(nodeAt(result.draft, 'lead').on.failed, nodeAt(draft, 'lead').on.failed);
  assertValid(result.draft);
});
