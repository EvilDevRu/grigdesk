import assert from 'node:assert/strict';
import test from 'node:test';

import { makeDraft } from '../fixtures/routes-editor.mjs';
import { buildRouteGraph } from '../../shared/pipeline/routeGraphView.ts';

process.env.NODE_ENV = 'test';

test('RE-G2-01: ручные позиции переопределяют змейку только для известных узлов', () => {
  const draft = makeDraft();
  const source = draft.routes.quick.route;
  const machine = {
    entry: source.entry,
    sequence: { main: source.sequence.main ?? [], tail: [] },
    nodes: source.nodes,
  };
  const graph = buildRouteGraph(machine, 'quick', {
    workspaceMode: 'shared',
    positions: { build: [900, 40], ghost: [1, 2] },
  });

  const displayOf = (originId: string) => Object.entries(graph.nodeOrigins)
    .find(([, value]) => value.originId === originId)?.[0];

  const build = displayOf('build');
  const check = displayOf('check');

  assert.ok(build && check);
  assert.deepEqual(graph.pos[build], [900, 40]);
  assert.equal(displayOf('ghost'), undefined);
  assert.notDeepEqual(graph.pos[check], [900, 40]);
  assert.ok(Number.isFinite(graph.pos[check]?.[0]));
});
