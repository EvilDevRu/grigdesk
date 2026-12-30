import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';

import { fetchWithIsolatedDns } from '../fetchWithIsolatedDns.ts';
import catalog from './android-models.json' with { type: 'json' };
import type { SpeechModelStatus } from './capabilities.ts';

interface Weight {
  name: string;
  size: number;
  sha256: string;
}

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
 * Размер и SHA-256 проверяются до публикации и при первом использовании после запуска.
 * Повторная диктовка может использовать уже проверенный неизменённый файл.
 */
export class GgmlCache {
  private readonly directory: string;
  private readonly request: typeof fetch;
  private readonly checked = new Map<string, string>();

  constructor(root: string, request: typeof fetch = fetchWithIsolatedDns) {
    this.directory = path.join(root, 'whisper.cpp');
    this.request = request;
  }

  /**
   * Сравнение идентификатора и времён файла позволяет не читать гигабайт при каждой записи.
   * При смене файла или его метаданных сверяем всё содержимое заново.
   */
  private async verified(weight: Weight): Promise<boolean> {
    const file = path.join(this.directory, weight.name);
    const parent = await fs.lstat(this.directory).catch(() => null);
    const stat = await fs.lstat(file, { bigint: true }).catch(() => null);

    if (!parent?.isDirectory() || !stat?.isFile() || stat.size !== BigInt(weight.size)) {
      this.checked.delete(file);

      return false;
    }

    const identity = [stat.dev, stat.ino, stat.ctimeNs, stat.mtimeNs].join('/');

    if (this.checked.get(file) === identity) {
      return true;
    }

    const hash = createHash('sha256');

    for await (const chunk of createReadStream(file)) {
      hash.update(chunk);
    }

    if (hash.digest('hex') !== weight.sha256) {
      return false;
    }

    this.checked.set(file, identity);

    return true;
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

  async lookup(modelId: string): Promise<string | null> {
    const weight = files.get(modelId);

    return weight && await this.verified(weight) ? path.join(this.directory, weight.name) : null;
  }

  /**
   * Только новый временный файл. Сбой сети, неверные байты, остановка сервера
   * и отказ декодера оставляют прежнюю модель на месте.
   */
  async prepare(modelId: string, signal: AbortSignal, verify: (file: string) => Promise<void>) {
    const weight = files.get(modelId);

    if (!weight) {
      throw new Error('Неизвестная модель речи.');
    }

    await fs.mkdir(this.directory, { recursive: true });

    if (!(await fs.lstat(this.directory)).isDirectory()) {
      throw new Error('Нужен обычный каталог для кэша моделей.');
    }

    const target = path.join(this.directory, weight.name);
    const existing = await fs.lstat(target).catch(() => null);

    if (existing && !existing.isFile()) {
      throw new Error('Недопустимый путь модели речи.');
    }

    this.checked.delete(target);

    if (await this.verified(weight)) {
      await verify(target);

      return;
    }

    const temp = path.join(this.directory, `.${randomUUID()}.part`);

    try {
      await this.write(temp, weight, signal);
      await verify(temp);
      signal.throwIfAborted();
      await fs.rename(temp, target);
    } finally {
      await fs.rm(temp, { force: true });
    }
  }

  /**
   * Считаем размер и контрольную сумму по ходу приёма модели.
   * Ограничиваем и время ожидания сети, и число байтов на диске.
   */
  private async write(temp: string, weight: Weight, stop: AbortSignal) {
    const signal = AbortSignal.any([stop, AbortSignal.timeout(30 * 60_000)]);
    const file = await fs.open(temp, 'wx', 0o600);
    const hash = createHash('sha256');
    let bytes = 0;

    try {
      const body = await download(weight, signal, this.request);

      for await (const data of body) {
        bytes += data.length;
        signal.throwIfAborted();

        if (bytes > weight.size) {
          throw new Error('Превышен размер модели речи.');
        }

        hash.update(data);
        await file.writeFile(data);
      }

      if (bytes !== weight.size || hash.digest('hex') !== weight.sha256) {
        throw new Error('Размер или SHA-256 модели речи не совпадает.');
      }

      await file.sync();
    } finally {
      await file.close();
    }
  }
}
