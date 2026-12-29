import claude from './executors/claude.ts';
import codex from './executors/codex.ts';
import { chatSpeedModes, type ChatSpeed } from '../../../shared/chat/chatSpeed.ts';
import { config } from '../config.ts';
import { readGlmFactoryCatalog } from './glm/factoryCatalog.ts';
import { resolveDeepSeekRuntimeAsync } from './deepseek/runtimeProcess.ts';
import { readDeepSeekCatalog } from './deepseek/catalog.ts';
import { DEEPSEEK_FLASH, DEEPSEEK_FLASH_ALIASES, deepSeekFlashOption } from './deepseek/contract.ts';
import { qwenCatalog, qwenFactoryOptions } from './qwen/catalog.ts';
import { minimaxSeedModels } from './minimax/profile.ts';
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
  } else if (provider === 'minimax') {
    models = minimaxSeedModels().filter(({ id }) => includes(id)).map(({ id, efforts }) => ({
      id,
      label: id,
      efforts: ['', ...efforts],
      aliases: [],
    }));
  } else if (provider === 'qwen') {
    const entries = await qwenCatalog({
      ...config,
      rootDir: process.env.GRIGDESK_QWEN_CONFIG_ROOT || process.cwd(),
      deepseekBin: cli || config.deepseekBin,
    });

    models = qwenFactoryOptions(entries).filter((entry) => includes(entry.id));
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
        deepseekNpmBinding: null,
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
      const flash = deepSeekFlashOption(metadata.models.map((model) => model.id));

      models = metadata.models.flatMap((model) => {
        const id = model.id === flash ? DEEPSEEK_FLASH : model.id;

        if (!includes(id) || DEEPSEEK_FLASH_ALIASES.includes(id)) {
          return [];
        }

        return [{
          id,
          label: model.name,
          efforts: model.efforts.filter((effort) => ['off', 'low', 'high', 'max'].includes(effort)),
          aliases: id === DEEPSEEK_FLASH ? [...DEEPSEEK_FLASH_ALIASES] : [],
        }];
      });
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
