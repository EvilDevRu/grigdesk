import path from 'node:path';

import { PinnedSpeechCache, type Weight } from './pinnedCache.ts';
import { fetchWithIsolatedDns } from '../fetchWithIsolatedDns.ts';
import catalog from './android-models.json' with { type: 'json' };
import type { SpeechModelStatus } from './capabilities.ts';

const files = new Map<string, Weight>(Object.entries(catalog.files));

/**
 * Репозиторий и ревизия общие с Android. Перенаправление на CDN допускается
 * только по HTTPS внутри Hugging Face. В запросе нет учётных данных сервера.
 */
async function download(weight: Weight, signal: AbortSignal, request: typeof fetch) {
  let url = new URL(`https://huggingface.co/${catalog.repo}/resolve/${catalog.revision}/${weight.name}`);

  for (let attempt = 0; attempt < 5; attempt++) {
    const response = await request(url, {
      signal,
      redirect: 'manual',
      credentials: 'omit',
    });

    if (response.status === 200 && response.body) {
      return response.body;
    }

    await response.body?.cancel();

    const next = response.headers.get('location');

    if (!next || ![301, 302, 303, 307, 308].includes(response.status)) {
      break;
    }

    url = new URL(next, url);

    if (url.protocol !== 'https:' || url.port || url.username || url.password
      || !/(^|\.)(huggingface\.co|hf\.co)$/.test(url.hostname)) {
      break;
    }
  }

  throw new Error('Не удалось скачать модель речи с Hugging Face.');
}

/**
 * Общий механизм проверки файлов получает только закрытый каталог GGML.
 * Маршрут и политика разрешённых перенаправлений остаются у поставщика.
 */
export class GgmlCache extends PinnedSpeechCache {
  constructor(root: string, request: typeof fetch = fetchWithIsolatedDns) {
    super(path.join(root, 'whisper.cpp'), files, (weight, signal) => download(weight, signal, request));
  }

  async statuses(): Promise<SpeechModelStatus[]> {
    return Promise.all(Array.from(files, async ([modelId, weight]) => ({
      modelId,
      repo: catalog.repo,
      revision: catalog.revision,
      sizeMb: Math.ceil(weight.size / 1_000_000),
      cached: await this.verified(weight),
    })));
  }
}
