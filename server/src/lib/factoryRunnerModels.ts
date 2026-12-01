import claude from './executors/claude.ts';
import codex from './executors/codex.ts';
import qwen from './executors/qwen.ts';
import { chatSpeedModes, type ChatSpeed } from '../../../shared/chat/chatSpeed.ts';
import { isRecord } from '../../../shared/lib/objects.ts';
import { config } from '../config.ts';
import { readGlmFactoryCatalog } from './glm/factoryCatalog.ts';
import { resolveDeepSeekRuntimeAsync } from './deepseek/runtimeProcess.ts';
import { readDeepSeekCatalog } from './deepseek/catalog.ts';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export interface FactoryModelOption {
  id: string;
  label: string;
  efforts: string[];
  aliases: string[];
  speedModes?: ChatSpeed[];
}

/**
 * Читает только native metadata, без реестра чатов и обращения к модели.
 * Переданный каталог раннера ограничивает canonical id. Effort принадлежит конкретной модели.
 */
export async function collectFactoryRunnerModels(
  provider: string, catalog: string | null, cli?: string,
): Promise<FactoryModelOption[]> {
  const ids = catalog?.split('\n').filter(Boolean).map((line) => line.split('\t')[0]!);
  const includes = (id: string) => ids === undefined || ids.includes(id);
  let models: FactoryModelOption[];

  if (provider === 'codex') {
    const entries = await codex.catalog({
      codexBin: cli || process.env.GRIGDESK_CODEX_BIN || config.codexBin,
    });

    models = (entries || []).flatMap((entry) => {
      const id = String(entry.id);
      const efforts = entry.efforts;

      return includes(id) && Array.isArray(efforts) && efforts.length ? [{
        id,
        label: String(entry.name || id),
        efforts: efforts.map(String),
        aliases: [],
        speedModes: chatSpeedModes(codex.chatSpeed, entry),
      }] : [];
    });
  } else if (provider === 'claude') {
    const selected = { ...config, claudeBin: cli || process.env.GRIGDESK_CLAUDE_BIN || config.claudeBin };
    const [entries, ladder] = await Promise.all([claude.catalog(selected), claude.efforts(selected)]);

    models = (entries || []).flatMap((entry) => {
      const model = entry as Record<string, unknown>;
      const levels = claude.modelEfforts(model, ladder, ladder);

      if (!Array.isArray(levels) || model.effortUnverified) {
        return [];
      }

      return [{
        id: String(model.id),
        label: String(model.name || model.id),
        efforts: levels.length ? [...levels] : [''],
        aliases: Array.isArray(model.aliases) ? model.aliases.map(String) : [],
        speedModes: chatSpeedModes(claude.chatSpeed, entry),
      }];
    });
  } else if (provider === 'qwen') {
    const entries = await qwen.catalog!({
      ...config,
      rootDir: process.env.GRIGDESK_QWEN_CONFIG_ROOT || process.cwd(),
      deepseekBin: cli || config.deepseekBin,
    });

    const available = Array.isArray(entries) ? entries.filter(isRecord) : [];

    models = available.filter((entry) => !entry.nonChat && includes(String(entry.id))).map((entry) => ({
      id: String(entry.id),
      label: String(entry.name || entry.id),
      efforts: [''],
      aliases: [],
    }));
  } else if (provider === 'kimi') {
    models = (ids ?? []).map((id) => ({
      id,
      label: id,
      efforts: ['low', 'high', 'max'],
      aliases: [],
    }));
  } else if (provider === 'glm') {
    const runtimeConfig = {
      ...config,
      deepseekRuntimeMode: 'binary' as const,
      deepseekCacheDir: process.env.GRIGDESK_DEEPSEEK_CACHE_DIR || config.deepseekCacheDir,
      ...(cli ? {
        deepseekBin: cli,
        deepseekBinOverride: cli,
        deepseekManagedBin: undefined,
      } : {}),
    };
    const runtime = await resolveDeepSeekRuntimeAsync(runtimeConfig);
    const entries = await readGlmFactoryCatalog(runtime);

    models = entries.filter((model) => includes(model.id)).map((model) => ({
      id: model.id,
      label: model.name,
      efforts: model.efforts,
      aliases: [],
    }));
  } else if (provider === 'deepseek') {
    const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'factory-models-'));

    try {
      const metadata = await readDeepSeekCatalog({ config: { ...config, deepseekRuntimeHome: temporary } });

      models = metadata.models.filter((model) => includes(model.id)).map((model) => ({
        id: model.id,
        label: model.name,
        efforts: model.efforts.filter((effort) => ['off', 'low', 'high', 'max'].includes(effort)),
        aliases: [],
      }));
    } finally {
      await fs.rm(temporary, { recursive: true, force: true });
    }
  } else {
    throw new Error('metadata_unavailable: неизвестный исполнитель');
  }

  if (!models.length) {
    throw new Error('metadata_unavailable: каталог моделей недоступен');
  }

  return models;
}
