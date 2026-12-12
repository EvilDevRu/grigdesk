import assert from 'node:assert/strict';
import test from 'node:test';

import { buildCodexExecArgs, parseCodexModelList } from '../../server/src/lib/executors/codex.ts';
import claude, {
  buildClaudeUntrustedArgs,
  claudeReasoningMetadata,
  claudeThinkingDisabledArgs,
} from '../../server/src/lib/executors/claude.ts';
import { kimiSeedModels } from '../../server/src/lib/kimi/profile.ts';
import {
  reasoningDepthEfforts,
  reasoningOffEffort,
  reasoningResumeEffort,
} from '../../shared/chat/reasoning.ts';

test('выключение рассуждения читается из явного поля и не путается с глубиной', () => {
  const qwen = {
    efforts: ['none', 'low', 'high', 'max'],
    reasoningOff: 'none',
  };

  assert.equal(reasoningOffEffort(qwen), 'none');
  assert.deepEqual(reasoningDepthEfforts(qwen), ['low', 'high', 'max']);
  assert.equal(reasoningResumeEffort(qwen, 'high'), 'high');
  assert.equal(reasoningResumeEffort(qwen, 'none'), '');

  const deepseek = { efforts: ['off', 'low', 'high'], reasoningOff: 'off' };

  assert.equal(reasoningOffEffort(deepseek), 'off');
  assert.deepEqual(reasoningDepthEfforts(deepseek), ['low', 'high']);

  // Нижняя совместимость: старый каталог без поля всё равно узнаёт выключение.
  assert.equal(reasoningOffEffort({ efforts: ['off', 'high'] }), 'off');
});

test('always запрещает тумблер и оставляет только объявленную глубину', () => {
  const model = {
    efforts: ['none', 'low', 'high', 'max'],
    reasoningAlways: true,
  };

  assert.equal(reasoningOffEffort(model), undefined);
  assert.deepEqual(reasoningDepthEfforts(model), ['none', 'low', 'high', 'max']);
});

test('сервисное умолчание возвращается, если прежняя глубина недопустима', () => {
  const model = {
    efforts: ['none', 'low', 'high', 'max'],
    reasoningOff: 'none',
    defaultEffort: 'high',
  };

  assert.equal(reasoningResumeEffort(model, 'low'), 'low');
  assert.equal(reasoningResumeEffort(model, 'ultra'), 'high');
  assert.equal(reasoningResumeEffort({ ...model, defaultEffort: 'ultra' }, undefined), '');
  assert.equal(reasoningResumeEffort({ efforts: ['off'] }, undefined), '');
});

test('Codex объявляет none только для конкретной модели', () => {
  const models = parseCodexModelList({ data: [
    {
      id: 'gpt-with-off',
      model: 'gpt-with-off',
      displayName: 'With off',
      supportedReasoningEfforts: [{ reasoningEffort: 'none' }, { reasoningEffort: 'high' }],
    },
    {
      id: 'gpt-without-off',
      model: 'gpt-without-off',
      displayName: 'Without off',
      supportedReasoningEfforts: [{ reasoningEffort: 'high' }],
    },
  ] });
  const byId = new Map(models.map((model) => [model.id, model]));

  assert.equal(byId.get('gpt-with-off').reasoningOff, 'none');
  assert.equal(byId.get('gpt-without-off').reasoningOff, undefined);
});

test('Kimi с always_thinking получает глубину без выключения', () => {
  const models = kimiSeedModels();
  const k3 = models.find((model) => model.id === 'kimi-code/k3');
  const coding = models.find((model) => model.id === 'kimi-code/kimi-for-coding');

  assert.equal(k3.reasoningAlways, true);
  assert.deepEqual(k3.efforts, ['low', 'high', 'max']);
  assert.equal(k3.reasoningOff, undefined);
  assert.equal(reasoningOffEffort(k3), undefined);
  assert.equal(coding.reasoningAlways, true);
  assert.deepEqual(coding.efforts, []);
});

test('Claude не обещает выключение моделям 5.5/Fable и стороннему маршруту', () => {
  assert.deepEqual(claudeReasoningMetadata({ id: 'claude-opus-5-5' }), { reasoningAlways: true });
  assert.deepEqual(claudeReasoningMetadata({ id: 'claude-fable-5' }), { reasoningAlways: true });
  assert.deepEqual(claudeReasoningMetadata({ id: 'claude-haiku-5-5[1m]' }), { reasoningAlways: true });
  assert.deepEqual(claudeReasoningMetadata({ id: 'claude-opus-4-6' }), { reasoningOff: 'off' });
  assert.deepEqual(claudeReasoningMetadata({ id: 'claude-opus-4-6' }, 'https://proxy.test'),
    { reasoningAlways: true });
  assert.deepEqual(claudeReasoningMetadata({ id: 'claude-opus-4-6', effortUnverified: true }), {});
  assert.deepEqual(claudeReasoningMetadata({ id: 'opus' }), {});
});

test('Claude включает thinking-off флагом только на поддерживающей версии', () => {
  assert.deepEqual(claudeThinkingDisabledArgs('2.1.166 (Claude Code)'), ['--thinking', 'disabled']);
  assert.deepEqual(claudeThinkingDisabledArgs('2.1.306 (Claude Code)'), ['--thinking', 'disabled']);
  assert.deepEqual(claudeThinkingDisabledArgs('2.1.165 (Claude Code)'), []);
  assert.deepEqual(claudeThinkingDisabledArgs(null), []);
});


test('Claude добавляет off к допустимым ступеням и не прячет модели без effort', () => {
  const ladder = ['low', 'medium', 'high', 'xhigh'];

  assert.deepEqual(
    claude.modelEfforts({
      capabilities: ['effort'],
      effortGates: [],
      reasoningOff: 'off',
    }, ladder),
    ['off', 'low', 'medium', 'high', 'xhigh'],
  );
  assert.deepEqual(
    claude.modelEfforts({ capabilities: [], reasoningOff: 'off' }, ladder),
    ['off'],
  );
  assert.deepEqual(
    claude.modelEfforts({
      capabilities: ['effort'],
      effortGates: [],
      reasoningAlways: true,
    }, ladder),
    ladder,
  );
  assert.deepEqual(claude.modelEfforts({ effortUnverified: true, reasoningOff: 'off' }, ladder), []);
});


test('Claude в выключенном положении не передаёт --effort и просит настройку запуска', () => {
  const args = buildClaudeUntrustedArgs({ model: 'claude-opus-4-6', effort: 'off' });
  const settingsAt = args.indexOf('--settings');
  const settings = JSON.parse(args[settingsAt + 1]);

  assert.equal(args.includes('--effort'), false);
  assert.equal(settings.alwaysThinkingEnabled, false);

  const enabled = buildClaudeUntrustedArgs({ model: 'claude-opus-4-6', effort: 'high' });

  assert.equal(enabled[enabled.indexOf('--effort') + 1], 'high');
  assert.equal(JSON.parse(enabled[enabled.indexOf('--settings') + 1]).alwaysThinkingEnabled, undefined);
});


test('Codex передаёт объявленный none тем же параметром запуска', () => {
  const args = buildCodexExecArgs({
    message: 'off',
    cwd: '/work',
    model: 'gpt-with-off',
    effort: 'none',
    sessionId: null,
  });

  assert.ok(args.includes('model_reasoning_effort="none"'));
});
