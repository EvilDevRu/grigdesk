import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

import { invokeFactoryStatusTool } from '../../server/src/lib/factory/statusPort.ts';
import { factoryStatusFailureCode } from '../../server/src/lib/factory/statusDiagnostic.ts';
import { factoryStatusBoundaryArgs } from '../../server/src/lib/factoryStatusArgs.ts';

test('SB-STATUS: следующий stage проходит только полным result ведущего', () => {
  assert.deepEqual(factoryStatusBoundaryArgs({ result: 'done' }, ''), []);

  const value = {
    result: 'failed',
    nextStage: true,
    stageClosed: ['fixture-1'],
    stageSummary: 'Готово',
  };

  assert.deepEqual(factoryStatusBoundaryArgs(value, 'lead'), [
    '--next-stage', '--stage-closed', 'fixture-1', '--stage-summary', 'Готово',
  ]);
  assert.throws(() => factoryStatusBoundaryArgs(value, 'worker'));
  assert.throws(() => factoryStatusBoundaryArgs({ ...value, stageClosed: [] }, 'lead'));
  assert.throws(() => factoryStatusBoundaryArgs({ ...value, result: 'done' }, 'lead'));
  assert.throws(() => factoryStatusBoundaryArgs({ ...value, stageSummary: 'one\ntwo' }, 'lead'));
  assert.throws(() => factoryStatusBoundaryArgs({ result: 'done', stageClosed: null }, 'lead'));
  assert.throws(() => factoryStatusBoundaryArgs({ result: 'done', stageSummary: null }, 'lead'));
  assert.throws(() => factoryStatusBoundaryArgs({ result: 'done', nextStage: 'true' }, 'lead'));
});

test('SB-STATUS: отказ границы называет присланные поля или недостающие части сдачи', () => {
  assert.throws(() => factoryStatusBoundaryArgs({
    result: 'done',
    nextStage: true,
    stageSummary: 'Итог',
  }, 'worker'), (error) => {
    assert.match(error.message, /поля nextStage, stageSummary /u);
    assert.doesNotMatch(error.message, /stageClosed/u);
    assert.equal(factoryStatusFailureCode(error.message), 'status_boundary');

    return true;
  });

  assert.throws(() => factoryStatusBoundaryArgs({
    result: 'done',
    nextStage: true,
  }, 'lead'), (error) => {
    assert.match(error.message, /result.*failed.*stageClosed.*stageSummary/u);
    assert.doesNotMatch(error.message, /nextStage/u);
    assert.equal(factoryStatusFailureCode(error.message), 'status_boundary');

    return true;
  });
});

test('status port сообщает конкретные поля границы до вызова writer', async () => {
  const root = path.resolve('fixture');
  const env = {
    FACTORY_RUN_TASK: '7',
    FACTORY_RUN_STAGE: 'SKEPTIC',
    FACTORY_RUN_ID: 'run_1',
    FACTORY_RUN_EPOCH: '1',
    FACTORY_RUN_ATTEMPT: 'a_' + 'a'.repeat(32),
    FACTORY_STATE: root,
    FACTORY_STATUS_MODE: 'request',
    FACTORY_STATUS_REQUEST_DIR: path.join(root, 'logs', 'runs', 't7', 'SKEPTIC', 'run_1', 'control-requests'),
    FACTORY_STATUS_ENGINE_PROTOCOL: 'go-v1',
    FACTORY_STATUS_ENGINE_HOME: root,
    FACTORY_STATUS_BIN: path.join(root, 'factory'),
  };

  await assert.rejects(invokeFactoryStatusTool(env, 'stage_result', {
    result: 'done',
    nextStage: true,
    stageSummary: 'Итог',
  }), (error) => {
    assert.match(error.message, /поля nextStage, stageSummary /u);
    assert.doesNotMatch(error.message, /stageClosed/u);
    assert.equal(factoryStatusFailureCode(error.message), 'status_boundary');

    return true;
  });

  await assert.rejects(invokeFactoryStatusTool({ ...env, FACTORY_LOOP_ROLE: 'lead' }, 'stage_result', {
    result: 'failed',
    stageClosed: [],
    stageSummary: 'Итог',
  }), (error) => {
    assert.match(error.message, /nextStage.*true.*stageClosed/u);
    assert.doesNotMatch(error.message, /stageSummary/u);
    assert.equal(factoryStatusFailureCode(error.message), 'status_boundary');

    return true;
  });
});
