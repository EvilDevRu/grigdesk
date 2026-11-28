import test from 'node:test';

// Интеграционный сценарий запускается только по явному пути к внешнему ELF.
// Локальные контрактные тесты используют обычный test и всегда выполняются.
export const testWithDeepSeekBinary = process.env.GRIGDESK_TEST_DEEPSEEK_BINARY ? test : test.skip;
