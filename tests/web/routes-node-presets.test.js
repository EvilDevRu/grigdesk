import assert from 'node:assert/strict';
import test from 'node:test';

import { machine } from '../../server/seed/pipeline-sample/profile/routes/common.mjs';
import {
  stageFailureFields, stageFailurePreset, stageRightsFields, stageRightsPreset,
} from '../../web/src/views/routes/routeNodePresets.ts';

test('Пресеты прав преобразуются в обе стороны и совместимы с числом исполнителей', () => {
  for (const [preset, count] of [['read', 4], ['write', 1], ['stand', 3]]) {
    const { policy, fanout } = stageRightsFields(preset, count);

    assert.deepEqual(stageRightsPreset(policy, fanout), { preset, executors: count });
  }

  const { policy, fanout } = stageRightsFields('write', 6);

  assert.equal(fanout.maxExecutors, 1);
  assert.equal(stageRightsPreset({ ...policy, filesystem: 'transactional-write' }, fanout), null);

  const specialClasses = {
    ...policy,
    budgetClass: 'custom',
    timeoutClass: 'delivery',
  };

  assert.deepEqual(stageRightsPreset(specialClasses, fanout), {
    preset: 'write',
    executors: 1,
  });
  assert.equal(stageRightsPreset(policy, { ...fanout, degrade: 'allow-single' }), null);
  assert.deepEqual(stageRightsPreset({ filesystem: 'workspace-write' }, fanout), {
    preset: 'write',
    executors: 1,
  });
});

test('Права распознаются у исполнителей трёх маршрутов образца', () => {
  const routes = {
    small: ['build', 'verify', 'review', 'recheck', 'browser', 'gate_accept'],
    feature: ['plan', 'skeptic', 'gate_plan', 'tests', 'build', 'verify', 'browser', 'audit', 'gate_accept'],
    debug: ['repro', 'diagnose', 'build', 'verify', 'review', 'recheck', 'browser', 'gate_accept'],
  };
  const expected = {
    browser: 'stand',
    build: 'write',
    review: 'write',
    ship: 'write',
    tests: 'write',
  };

  for (const [route, sequence] of Object.entries(routes)) {
    for (const node of machine(route, sequence).nodes.filter((item) => item.executor !== 'status')) {
      const rights = stageRightsPreset(node.policy, node.fanout);

      if (node.executor === 'gate') {
        assert.equal(rights, null, `${route}/${node.id}: у решения человека нет прав запуска`);
      } else {
        assert.deepEqual(rights, { preset: expected[node.id] ?? 'read', executors: 1 },
          `${route}/${node.id}`);
      }
    }
  }
});

test('Пресеты отказов преобразуются в обе стороны, включая область сброса', () => {
  const order = ['one', 'two', 'three'];
  const agent = {
    executor: 'agent',
    id: 'three',
    policy: { filesystem: 'workspace-write' },
  };

  for (const preset of ['ask', 'return', 'self-fix', 'stop']) {
    const rule = preset === 'return' ? { preset, targetId: 'one' } : { preset };
    const fields = stageFailureFields(rule, order, agent);
    const node = {
      ...agent,
      onFailure: fields.onFailure,
      on: { failed: fields.action },
      retry: { productFailure: fields.productFailure },
    };

    assert.deepEqual(stageFailurePreset(node, order), rule);
    assert.deepEqual(fields.onFailure.human, { stop: 'human' });
    assert.deepEqual(fields.onFailure.environment, { stop: 'human' });

    if (preset === 'return') {
      assert.deepEqual(fields.onFailure.tests, { rewind: 'one', reset: order });
      node.onFailure.plan = { rewind: 'two', reset: order.slice(1) };
      assert.equal(stageFailurePreset(node, order), null);
    }
  }

  assert.equal(stageFailureFields({ preset: 'return', targetId: 'three' }, order, agent), null);
});

test('У ворот правило действует на отклонение без onFailure', () => {
  const gate = { executor: 'gate', id: 'gate' };
  const order = ['one', 'gate'];
  const rule = { preset: 'return', targetId: 'one' };
  const fields = stageFailureFields(rule, order, gate);

  assert.equal(fields.onFailure, undefined);
  assert.deepEqual(stageFailurePreset({ ...gate, on: { rejected: fields.action } }, order), rule);
});
