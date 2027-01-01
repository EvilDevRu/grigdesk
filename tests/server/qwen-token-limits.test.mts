import assert from 'node:assert/strict';
import test from 'node:test';

import { openAiModelTokenLimits } from '../../server/src/lib/modelTokenLimits.ts';
import { mergeCatalogModel } from '../../server/src/lib/modelsRegistry.ts';
import { loadQwenCatalog, qwenCatalog } from '../../server/src/lib/qwen/catalog.ts';
import { QWEN_SERVICES } from '../../server/src/lib/qwen/services.ts';
import { qwenRequestBudget } from '../../server/src/lib/qwen/tokenLimits.ts';
import { qwenFixture, sourceSettings } from '../helpers/qwenFixture.mjs';

const route = 'https://token-plan.maas.qwencloudapi.com/compatible-mode/v1';

/**
 * В тесте и карточку, и маршрут проверяем через один публичный сервис.
 * Модель вне списка ключа может быть в справочнике, но не должна попасть в результат.
 */
function marketDocument(limits: Record<string, unknown>, baseUrl = route, provider = 'alibaba-token-plan') {
  const models = Object.fromEntries(Object.entries(limits).map(([id, limit]) => [id, {
    id,
    api: { 'chat-completions': { base_url: baseUrl } },
    limit,
  }]));

  return { id: provider, models };
}

test('Окно и предел ответа из /models проверяются независимо без неявного преобразования', () => {
  for (const bad of [0, -1, 0.1, 1.6, '256000', null, [], {}, true, Infinity, NaN, 2 ** 53]) {
    assert.deepEqual(openAiModelTokenLimits({
      context_length: bad,
      top_provider: { max_completion_tokens: bad },
      max_input_tokens: 90_000,
      max_tokens: 4_000,
      limit: { input: 99_999 },
      capabilities: { reasoning: { budget: { max: 30_000 } } },
      generationConfig: { contextWindowSize: 1_000_000 },
    }), {});
  }

  assert.deepEqual(openAiModelTokenLimits({
    top_provider: { context_length: 80_000, max_completion_tokens: null },
    context_length: 90_000,
    max_output_tokens: 8_000,
  }), { context: 80_000, maxOutput: 8_000 });
  assert.deepEqual(openAiModelTokenLimits({
    max_model_len: 4_096,
    max_completion_tokens: 700,
  }), { context: 4_096, maxOutput: 700 });
});

test('Qwen4 35B-A3B дополняет прямой маршрут, сохраняя приоритет ответа сервиса', async (t) => {
  const { config } = await qwenFixture(t, { settings: {} });
  const id = 'qwen4-35b-a3b';

  process.env.GRIGDESK_QWEN_SERVICE = 'qwencloud-token';

  const { models } = await loadQwenCatalog(config, {
    fetch: async () => Response.json({ data: [{ id }, { id: id + '-unknown' }] }),
    marketplaceFetch: async () => Response.json(marketDocument({})),
  });

  assert.equal(models[0]?.imageInput, true);
  assert.deepEqual(models[0]?.card.efforts, ['none', 'low', 'high', 'xhigh']);
  assert.deepEqual(qwenRequestBudget(models[0]!.limits), { context: 1_000_000, maxTokens: 262_144 });
  assert.equal(qwenRequestBudget(models[0]!.limits, { effort: 'none' }).maxTokens, 131_072);
  assert.equal(models[1]?.imageInput, false);
  assert.deepEqual(models[1]?.card.efforts, []);
});

test('Каталог и маршрут Qwen получают лимиты от подключения, затем от точного справочника', async (t) => {
  const { config } = await qwenFixture(t, { settings: {} });

  process.env.GRIGDESK_QWEN_SERVICE = 'qwencloud-token';

  const data: Record<string, unknown>[] = [
    { id: 'glm-5.4' },
    { id: 'new-model', context_length: 300_000 },
    { id: 'partial', max_output_tokens: 4_000 },
    {
      id: 'qwen4-max',
      context_window: 900_000,
      max_completion_tokens: 200_000,
    },
    { id: 'qwen3.8-flash' },
    { id: 'entire-window' },
    { id: 'invalid' },
    { id: 'output-only' },
    { id: 'context-only' },
  ];
  const limits = {
    'glm-5.4': { context: 1_048_576, output: 131_072 },
    'new-model': { context: 1_048_576, output: 60_000 },
    partial: { context: 140_000, output: 30_000 },
    'qwen4-max': { context: 1_000_000, output: 262_144 },
    'qwen3.8-flash': { context: 600_000, output: 27_000 },
    'entire-window': { context: 262_144, output: 262_144 },
    invalid: { context: '32768', output: 0 },
    'output-only': { input: 200_000, output: 90_000 },
    'context-only': { context: 130_000, input: 1_000 },
    absent: { context: 400_000, output: 40_000 },
  };
  const sources = {
    fetch: async () => Response.json({ data }),
    marketplaceFetch: async () => Response.json(marketDocument(limits)),
  };
  const cards = await qwenCatalog(config, sources);
  const { models } = await loadQwenCatalog(config, sources);

  assert.deepEqual(models.map(({ card }) => card), cards);
  assert.deepEqual(cards.map(({ id }) => id), data.map(({ id }) => `${id}(openai)`));

  const budgets = models.map((model) => {
    const { context, maxTokens } = qwenRequestBudget(model.limits);

    return [context, maxTokens];
  });

  assert.deepEqual(budgets, [
    [1_048_576, 131_072],
    [300_000, 60_000],
    [140_000, 4_000],
    [900_000, 200_000],
    [600_000, 27_000],
    [262_144, 131_072],
    [32_768, 8_192],
    [32_768, 8_192],
    [130_000, 8_192],
  ]);
  assert.equal(cards[0]?.context, 1_048_576);
  assert.equal(cards[0]?.maxOutput, 131_072);
  assert.equal(cards[5]?.maxOutput, 262_144);
  assert.equal(cards[6]?.contextUnverified, true);
  assert.equal(cards[6]?.context, undefined);
  assert.equal(cards[6]?.maxOutput, undefined);
  assert.equal(cards[7]?.context, undefined);
  assert.equal(cards[7]?.maxOutput, 90_000);
  assert.equal(cards[8]?.maxOutput, undefined);
  assert.doesNotMatch(JSON.stringify(cards), /baseUrl|apiKey|envKey|DASHSCOPE|tokenLimits/u);
  assert.equal(qwenRequestBudget(models[3]!.limits, { effort: 'none' }).maxTokens, 131_072);
  assert.equal(qwenRequestBudget(models[2]!.limits, { factory: true }).maxTokens, 4_000);
  assert.equal(qwenRequestBudget(models[0]!.limits, { factory: true }).maxTokens, 8_192);

  limits['glm-5.4'] = { context: 700_000, output: 90_000 };
  data[1]!.context_length = 250_000;

  const refreshed = await qwenCatalog(config, sources);

  assert.equal(refreshed[0]?.context, 700_000);
  assert.equal(refreshed[0]?.maxOutput, 90_000);
  assert.equal(refreshed[1]?.context, 250_000);
});

test('Ручные параметры Qwen работают без сети и не переносятся между одноимёнными маршрутами', async (t) => {
  const settings = sourceSettings(route);

  Object.assign(settings.modelProviders.openai[0]!.generationConfig, {
    contextWindowSize: '200000',
    samplingParams: { max_tokens: 17_000 },
  });
  Object.assign(settings.modelProviders.anthropic[0]!, {
    tokenLimits: { context: 1_000_000, maxOutput: 90_000 },
  });

  const { config } = await qwenFixture(t, { settings });
  const requests: string[] = [];
  const fetch: typeof globalThis.fetch = async (url) => {
    requests.push(String(url));

    return new Response(null, { status: 500 });
  };
  const { models } = await loadQwenCatalog(config, { fetch, marketplaceFetch: fetch });

  assert.deepEqual(requests, []);
  assert.deepEqual(qwenRequestBudget(models[0]!.limits), { context: 200_000, maxTokens: 17_000 });
  assert.deepEqual(qwenRequestBudget(models[1]!.limits), { context: 32_768, maxTokens: 8_192 });
  assert.equal(models[0]?.card.maxOutput, 17_000);
  assert.equal(models[1]?.card.contextUnverified, true);
});

test('Coding Plan и OpenRouter дополняют только лимиты, не наследуя чужие возможности', async (t) => {
  const { config } = await qwenFixture(t, { settings: {} });

  for (const [service, provider] of [
    ['coding-intl', 'alibaba-coding-plan'],
    ['coding-china', 'alibaba-coding-plan-cn'],
    ['openrouter', 'openrouter'],
  ] as const) {
    process.env.GRIGDESK_QWEN_SERVICE = service;

    const { baseUrl } = QWEN_SERVICES.find(({ value }) => value === service)!;
    const document = marketDocument({ future: { context: 250_000, output: 45_000 } }, baseUrl, provider);
    const urls: string[] = [];
    const row: Record<string, unknown> = { id: 'future' };

    Object.assign(document.models.future!, {
      modalities: { input: ['image'] },
      capabilities: { reasoning: { supported: true, effort: ['high'] } },
    });

    const sources = {
      fetch: async () => Response.json({ data: [row] }),
      marketplaceFetch: async (url: string | URL | Request) => {
        urls.push(String(url));

        return Response.json(document);
      },
    };
    const [card] = await qwenCatalog(config, sources);

    assert.ok(card);
    assert.equal(card.context, 250_000);
    assert.equal(card.maxOutput, 45_000);
    assert.deepEqual(card.inputModalities, ['text']);
    assert.deepEqual(card.efforts, []);

    row.context_length = 120_000;
    row.top_provider = { max_completion_tokens: 22_000 };

    const [fresh] = await qwenCatalog(config, sources);

    assert.equal(fresh?.context, 120_000);
    assert.equal(fresh?.maxOutput, 22_000);
    assert.deepEqual(urls, [`https://models.dev/experimental/v2.0/providers/${provider}.json`]);
  }
});

test('Одинаковый ID на другом API не получает кэш прежнего подключения', async (t) => {
  const { config } = await qwenFixture(t, { settings: {} });

  process.env.GRIGDESK_QWEN_SERVICE = 'qwencloud-token';

  const fetch: typeof globalThis.fetch = async (url) => Response.json({
    data: [{
      id: 'shared',
      ...(url === `${route}/models` ? { context_length: 200_000, max_output_tokens: 40_000 } : {}),
    }],
  });
  const [original] = await qwenCatalog(config, { fetch });
  const foreign = {
    fetch,
    service: { label: 'Другое подключение', baseUrl: 'https://other.example.test/v1' },
  };
  const { models } = await loadQwenCatalog(config, foreign);
  const { id, contextUnverified, contextRuntimeOnly } = models[0]!.card;

  assert.ok(original);
  assert.equal(original.context, 200_000);
  assert.equal(original.maxOutput, 40_000);

  const other = mergeCatalogModel({
    id,
    contextUnverified,
    contextRuntimeOnly,
  }, {
    id: original.id,
    context: original.context,
    maxOutput: original.maxOutput,
  });

  assert.equal(models[0]?.card.context, undefined);
  assert.equal(other.context, undefined);
  assert.equal(other.maxOutput, undefined);
  assert.equal(other.contextUnverified, true);
  await assert.rejects(qwenCatalog(config, {
    ...foreign,
    fetch: async () => new Response(null, { status: 401 }),
  }), /HTTP 401/u);
  assert.equal((await loadQwenCatalog(config, { fetch })).models[0]?.card.context, 200_000);
});

test('Отмена и смена ключа во время чтения models.dev не публикуют старый маршрут', async (t) => {
  const { config } = await qwenFixture(t, { settings: {} });
  const fetch = async () => Response.json({ data: [{ id: 'future' }] });
  const controller = new AbortController();
  let finish!: (response: Response) => void;
  const waiting = new Promise<Response>((resolve) => {
    finish = resolve;
  });

  process.env.GRIGDESK_QWEN_SERVICE = 'qwencloud-token';

  const catalog = qwenCatalog(config, {
    fetch,
    signal: controller.signal,
    marketplaceFetch: async () => {
      queueMicrotask(() => controller.abort());

      return waiting;
    },
  });

  await assert.rejects(catalog, { name: 'AbortError' });
  finish(new Response(null, { status: 503 }));

  await assert.rejects(qwenCatalog(config, {
    fetch,
    marketplaceFetch: async () => {
      process.env.DASHSCOPE_API_KEY = 'changed-during-public-lookup';

      return Response.json(marketDocument({ future: { context: 900_000 } }));
    },
  }), /настройки доступа изменились/u);
});
