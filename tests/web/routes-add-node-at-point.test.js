import assert from 'node:assert/strict';
import test from 'node:test';

import { makeDraft } from '../fixtures/routes-editor.mjs';
import { capabilities } from '../fixtures/routes-stage-wizard.mjs';
import { validateRoute } from '../../server/src/modules/routes/schema.ts';
import { compileModule, webFile } from './helpers/compile-vue.js';

process.env.NODE_ENV = 'test';

const api = await compileModule(webFile('src/views/routes/routeCommands.ts'));
const scope = { kind: 'route', routeId: 'quick' };

/**
 * Пустой маршрут не содержит скрытых ссылок на прежний пакет.
 * Остальные области каталога остаются исходной независимой фикстурой.
 */
function emptyDraft() {
  const draft = makeDraft();
  const bundle = draft.routes.quick;

  bundle.route.nodes = [];
  bundle.route.sequence = { main: [], tail: [] };
  bundle.route.entry = null;
  bundle.prompts = {};

  return draft;
}

function add(draft, point, stage = { executor: 'gate', work: 'Можно продолжать?' }) {
  return api.addNodeAtPoint(draft, scope, point, stage, capabilities);
}

test('RE-G5-01: ручной левый сосед ближе 120 px всё равно выбран слева', () => {
  const draft = makeDraft();

  draft.presentation['r:quick:build'] = { x: 200, y: 40 };
  draft.presentation['r:quick:check'] = { x: 700, y: 40 };

  const result = add(draft, { x: 300, y: 100 });
  const created = result.createdNodeIds[0];

  assert.equal(result.issues.length, 0);
  assert.ok(created);
  assert.equal(result.draft.routes.quick.route.nodes.find((node) => node.id === 'build').on.done.next,
    created);
  assert.deepEqual(result.draft.presentation[`r:quick:${created}`], { x: 300, y: 100 });
});

test('RE-G5-02: пустой маршрут получает решение человека и entry', () => {
  const result = add(emptyDraft(), { x: 120, y: 60 });
  const machine = result.draft.routes.quick.route;

  assert.equal(result.issues.length, 0);
  assert.equal(machine.nodes.length, 1);
  assert.equal(machine.nodes[0].executor, 'gate');
  assert.equal(machine.entry, machine.nodes[0].id);
  assert.deepEqual(machine.nodes[0].on.approved, { stop: 'done' });
});

test('RE-G5-05: без ручных координат выбран build между x=140 и x=480', () => {
  const result = add(makeDraft(), { x: 300, y: 50 });
  const created = result.createdNodeIds[0];
  const machine = result.draft.routes.quick.route;

  assert.equal(result.issues.length, 0);
  assert.equal(machine.nodes.find((node) => node.id === 'build').on.done.next, created);
  assert.equal(machine.nodes.find((node) => node.id === created).on.approved.next, 'check');
});

test('RE-G5-06: пустой custom сохраняет написанный текст побайтово', () => {
  const description = 'Проверь результат.\nСохрани полный отчёт, включая ё.';
  const result = add(emptyDraft(), { x: 120, y: 60 }, { executor: 'agent', work: description });
  const bundle = result.draft.routes.quick;
  const node = bundle.route.nodes.find((item) => item.id === result.createdNodeIds[0]);

  assert.equal(result.issues.length, 0);
  assert.equal(node.executor, 'agent');
  assert.equal(node.description, description);
  assert.deepEqual(node.prompt.blocks, [{ file: 'prompts/custom.md' }]);
  assert.equal(bundle.prompts['prompts/custom.md'], description);
});

test('RE-G5-07: команда сохраняет ID и права из декларации профиля', () => {
  const result = add(emptyDraft(), { x: 120, y: 60 }, { executor: 'command', work: 'verify' });
  const command = result.draft.routes.quick.route.nodes[0];

  assert.deepEqual(result.issues, []);
  assert.equal(command.commandId, 'verify');
  assert.equal(command.id, 'verify');
  assert.equal(command.runKey, 'VERIFY');
  assert.equal(command.policy.filesystem, 'state-only');
  assert.equal(command.policy.browser, 'forbid');
  assert.equal(command.retry.noResult, 0);
  assert.equal(command.prompt, undefined);

  const draft = emptyDraft();
  const refused = add(draft, { x: 120, y: 60 }, { executor: 'command', work: 'unknown' });

  assert.equal(refused.draft, draft);
  assert.equal(refused.issues[0].code, 'command_unavailable');
});

test('RE-G5-08: нет левого узла — отказ, никакого добавления справа', () => {
  const before = makeDraft();
  const result = add(before, { x: 10, y: 50 });

  assert.equal(result.draft === before, true);
  assert.equal(result.issues[0].code, 'left_neighbor_missing');
  assert.equal(result.createdNodeIds.length, 0);
});

test('RE-G5-09: смешанные auto/manual точки и разные строки учитывают близость', () => {
  const before = makeDraft();

  before.presentation['r:quick:build'] = { x: 500, y: 900 };

  const result = add(before, { x: 600, y: 50 });
  const created = result.createdNodeIds[0];

  assert.equal(result.issues.length, 0);
  assert.equal(result.draft.routes.quick.route.nodes.find((node) => node.id === 'check').on.done.next,
    created);
});

test('Три собственных этапа получают отдельные ключи и инструкции, возврат сбрасывает цепочку', () => {
  let draft = makeDraft();
  let afterId = 'build';

  for (let index = 1; index <= 3; index += 1) {
    const text = `Инструкция ${index}`;
    const result = api.addNodeAtPoint(draft, scope, { x: 300 * index, y: 100 }, {
      executor: 'agent',
      work: text,
      returnTargetId: 'build',
    }, capabilities, afterId);

    assert.deepEqual(result.issues, []);
    draft = result.draft;
    afterId = result.createdNodeIds[0];

    const bundle = draft.routes.quick;
    const node = bundle.route.nodes.find((item) => item.id === afterId);
    const file = `prompts/${node.id}.md`;

    assert.equal(node.runKey.toLowerCase(), node.id);
    assert.deepEqual(node.prompt.blocks, [{ file }]);
    assert.equal(bundle.prompts[file], text);
    assert.deepEqual(node.onFailure.human, { stop: 'human' });
    assert.deepEqual(node.onFailure.environment, { stop: 'human' });
    assert.deepEqual(node.onFailure.tests, {
      rewind: 'build',
      reset: bundle.route.sequence.main.slice(0, index + 1),
    });
  }

  const nodes = draft.routes.quick.route.nodes.filter((node) => node.id.startsWith('custom'));

  assert.equal(new Set(nodes.map((node) => node.runKey)).size, 3);
});

test('Команда получает свободный ключ, если основной занят служебным статусом', () => {
  const draft = makeDraft();
  const status = draft.routes.quick.route.nodes.find((node) => node.id === 'check_status');

  status.key = 'VERIFY';

  const result = api.addNodeAtPoint(draft, scope, { x: 300, y: 100 },
    { executor: 'command', work: 'verify' }, capabilities, 'build');
  const { route, prompts } = result.draft.routes.quick;
  const node = route.nodes.find((item) => item.id === result.createdNodeIds[0]);

  assert.deepEqual(result.issues, []);
  assert.equal(node.id, 'verify_2');
  assert.equal(node.runKey, 'VERIFY_2');
  assert.equal(node.commandId, 'verify');
  assert.equal(route.nodes.find((item) => item.id === status.id).key, 'VERIFY');
  assert.doesNotThrow(() => validateRoute(route, {
    profile: 'sample',
    routeId: 'quick',
    promptFiles: Object.keys(prompts),
  }));
});
