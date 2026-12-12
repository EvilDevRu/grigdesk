import type { TurnFailureRule } from '../chat/turnFailures.ts';
import { DSH_TURN_FAILURE_RULES } from '../deepseek/turnFailureRules.ts';

export const QWEN_TURN_FAILURE_RULES: readonly TurnFailureRule[] = Object.freeze([
  {
    id: 'qwen.media-timeout',
    kind: 'upstream_timeout',
    pattern: /Download multimodal file timed out/i,
  },
  ...DSH_TURN_FAILURE_RULES,
]);
