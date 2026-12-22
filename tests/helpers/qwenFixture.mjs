import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import qwen from '../../server/src/lib/executors/qwen.ts';

export const QWEN_KEY = 'synthetic-qwen-secret-0123456789';

/**
 * Одинаковые имена в двух протоколах позволяют проверить выбор маршрута.
 * Ключи и адреса остаются внутри тестовой фикстуры.
 */
export function sourceSettings(baseUrl = 'http://127.0.0.1:9/v1') {
  return {
    modelProviders: {
      openai: [{
        id: 'shared-model',
        name: 'Локальная модель',
        envKey: 'QWEN_TEST_KEY',
        baseUrl,
        generationConfig: { contextWindowSize: 32768 },
      }],
      anthropic: [{
        id: 'shared-model',
        name: 'Второй маршрут',
        envKey: 'SECOND_QWEN_KEY',
        baseUrl: 'http://127.0.0.1:9/anthropic',
      }],
    },
  };
}

export const qwenAdapter = () => qwen;

/**
 * Фикстура читает только собственные settings, workspace и каталог данных.
 * После сценария она восстанавливает переменные окружения процесса тестов.
 * @param {import('node:test').TestContext} t
 * @param {{ settings?: Record<string, unknown> }} [options]
 */
export async function qwenFixture(t, { settings = sourceSettings() } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'grigdesk-qwen-'));

  t.after(() => rm(root, { recursive: true, force: true }));

  const workspace = path.join(root, 'workspace');
  const qwenHome = path.join(root, 'source-qwen');
  const dataHome = path.join(root, 'data');
  const config = {
    rootDir: workspace,
    dataHome,
    qwenHome,
    qwenRuntimeHome: path.join(dataHome, 'qwen-runtime'),
    deepseekCacheDir: path.join(root, 'harness-cache'),
    modelsPath: path.join(dataHome, 'models.json'),
  };
  const file = path.join(qwenHome, 'settings.json');

  const vars = {
    GRIGDESK_QWEN_SERVICE: '',
    DASHSCOPE_API_KEY: QWEN_KEY,
    QWEN_TEST_KEY: QWEN_KEY,
    SECOND_QWEN_KEY: 'synthetic-secondary-secret',
    QWEN_CODE_SYSTEM_DEFAULTS_PATH: path.join(root, 'defaults.json'),
    QWEN_CODE_SYSTEM_SETTINGS_PATH: path.join(root, 'system.json'),
  };

  for (const [key, value] of Object.entries(vars)) {
    const original = process.env[key];

    process.env[key] = value;
    t.after(() => {
      if (original === undefined) {
        delete process.env[key];
      }
      else {
        process.env[key] = original;
      }
    });
  }

  await Promise.all([workspace, qwenHome, dataHome].map((directory) => mkdir(directory)));

  const writeSettings = (value) => writeFile(file, typeof value === 'string' ? value : JSON.stringify(value));

  await writeSettings(settings);
  await writeFile(config.modelsPath, 'sentinel-owner-registry');

  return {
    root,
    workspace,
    config,
    file,
    writeSettings
  };
}
