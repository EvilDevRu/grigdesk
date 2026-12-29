import type { ChatSpeed } from '../../../../shared/chat/chatSpeed.ts';

// И каталог, и оба транспорта Codex используют одну таблицу нативных режимов.
// Явный Standard снимает ускорение только для данного запроса.
export const CODEX_SERVICE_TIER_BY_SPEED: Readonly<Record<ChatSpeed, string>> = {
  standard: 'default',
  fast: 'priority',
  ultrafast: 'ultrafast',
};
