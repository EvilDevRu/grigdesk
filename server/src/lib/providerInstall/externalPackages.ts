// Имя пакета и его команда одинаковы для описи адаптера и проверки перед запуском.
// Вспомогательный процесс получает только эти данные без загрузки самих исполнителей.
export const externalPackages = {
  claude: {
    packageId: '@anthropic-ai/claude-code',
    binName: 'claude',
  },
  codex: {
    packageId: '@openai/codex',
    binName: 'codex',
  },
  kimi: {
    packageId: '@moonshot-ai/kimi-code',
    binName: 'kimi',
  },
  minimax: {
    packageId: '@minimax-ai/code',
    binName: 'mcode',
  },
} as const;
