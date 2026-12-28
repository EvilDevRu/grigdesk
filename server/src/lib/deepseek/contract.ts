export const DEEPSEEK_PIN = Object.freeze({
  version: '0.1.5-rc.2',
  integrity: 'sha512-8Xc8hCQHcIWRmTCVU/xZdp6/qMsWMeAd2ObChKDEsfhUPJFXx6H0lgeb1DxUMD86HZrrVN+1bCvn1ppjZ/fOxw==',
});

export const DEEPSEEK_DIALECT = 'deepseek-harness-jsonl-v1';

// После двух пропущенных Pong Harness закрывает локальный WebSocket. Штатные 2 с
// приводили к обрыву при паузе сервера в 6 с, даже когда модель продолжала отвечать.
export const DSH_WEB_GATEWAY = Object.freeze({
  id: 'typert-gateway',
  config: Object.freeze({ websocketHeartbeatIntervalMs: 10_000 }),
});

export const DEEPSEEK_FLASH = '["deepseek-official","deepseek-flash"]';
export const DEEPSEEK_FLASH_ALIASES = Object.freeze([
  '["deepseek-official","deepseek-v4-flash"]',
  '["deepseek-official","deepseek-v4-flash-vision-exp"]',
]);
export const DEEPSEEK_FACTORY_MODELS = Object.freeze([
  DEEPSEEK_FLASH,
  '["deepseek-official","deepseek-v4-pro"]',
]);

/**
 * Конвейер хранит единый ID Flash. В старом Harness передаём только тот вариант,
 * который он действительно объявил. Другие модели и поставщики сюда не попадают.
 */
export function deepSeekFlashOption(available: readonly string[]): string | undefined {
  return [DEEPSEEK_FLASH, ...DEEPSEEK_FLASH_ALIASES].find((id) => available.includes(id));
}

export const DEEPSEEK_SANDBOX_MODES = Object.freeze([
  'read-only',
  'workspace-write',
  'danger-full-access',
] as const);
export const DEEPSEEK_CHAT_MODES = Object.freeze([
  'default',
  'auto',
  'read-only',
] as const);
export const DEEPSEEK_BASH_TOOL = 'bash';
export const DEEPSEEK_BASH_COMMAND_FIELD = 'command';

export type DeepSeekSandboxMode = typeof DEEPSEEK_SANDBOX_MODES[number];
export type DeepSeekChatMode = typeof DEEPSEEK_CHAT_MODES[number];
