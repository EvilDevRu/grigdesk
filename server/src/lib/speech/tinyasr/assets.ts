import path from 'node:path';
import { promises as fs } from 'node:fs';

import pack from '../../../../../shared/media/tinyasr.json' with { type: 'json' };
import { writeDurableFile } from '../../durableFile.ts';
import { PinnedSpeechCache, type Weight } from '../pinnedCache.ts';
import type { SpeechReadiness } from '../driverStatus.ts';
import type { DriverInstaller } from '../driverCatalog.ts';
import { runTiny } from './run.ts';

const files = new Map<string, Weight>(Object.entries(pack.files).map(([id, file]) => [
  id,
  {
    ...file,
    name: path.basename(file.name),
  },
]));

/**
 * Сетевой адрес восстанавливается по закреплённому манифесту.
 * Доступ к сети нужен только при явной установке комплекта.
 */
async function download(weight: Weight, signal: AbortSignal, request: typeof fetch) {
  const item = Object.values(pack.files).find((file) => file.sha256 === weight.sha256)!;
  const url = ['https://raw.githubusercontent.com', pack.repo, pack.revision, item.name].join('/');
  const response = await request(url, {
    signal,
    redirect: 'error',
    credentials: 'omit',
  });

  if (response.status !== 200 || !response.body) {
    await response.body?.cancel();

    throw new Error('Не удалось получить пакет Telegram TinyASR.');
  }

  return response.body;
}

/**
 * Включение атомарно даже при установке нескольких файлов. Удаление выключает
 * пакет, сохраняя проверенные файлы для повторной установки без сети.
 */
export class TinyAssets implements DriverInstaller {
  readonly directory: string;
  private readonly cache: PinnedSpeechCache;
  private readonly marker: string;

  constructor(root: string, request?: typeof fetch) {
    this.directory = path.join(root, 'tinyasr', pack.revision);
    this.marker = path.join(this.directory, 'installed');
    this.cache = new PinnedSpeechCache(this.directory, files, (file, signal) => {
      if (!request) {
        throw new Error('Сеть доступна только при установке пакета.');
      }

      return download(file, signal, request);
    });
  }

  /**
   * Старый маркер не маскирует потерю или подмену одного из файлов.
   * Отсутствие пакета остаётся штатным состоянием для пользователей Whisper.
   */
  async ready(): Promise<boolean> {
    const marker = await fs.lstat(this.marker).catch(() => null);

    if (!marker?.isFile() || marker.size !== pack.revision.length
      || await fs.readFile(this.marker, 'utf8') !== pack.revision) {
      return false;
    }

    const paths = await Promise.all([...files.keys()].map((id) => this.cache.lookup(id)));

    return paths.every(Boolean);
  }

  /**
   * Проба проходит через тот же воркер, что и настоящая диктовка.
   * На диск до успешного запуска декодера попадают только данные кэша.
   */
  async install(...[operation, model, signal, stage]: Parameters<DriverInstaller['install']>): Promise<void> {
    if (model !== pack.modelId) {
      throw new TypeError('Неизвестная модель TinyASR.');
    }

    signal.throwIfAborted();

    if (operation === 'uninstall') {
      await fs.rm(this.marker, { force: true });

      return;
    }

    await stage('model');

    for (const id of files.keys()) {
      signal.throwIfAborted();
      await this.cache.prepare(id, signal, async () => {});
    }

    await stage('verification');
    await runTiny({ directory: this.directory }, signal);
    signal.throwIfAborted();
    await writeDurableFile(this.marker, pack.revision);
  }

  async inspect() {
    const marker = await fs.lstat(this.marker).catch(() => null);

    return {
      managed: true,
      installed: Boolean(marker?.isFile()),
    };
  }
}

// Долгоживающие экземпляры без сети по каталогу данных. Небольшой предел
// удерживает память при смене каталога в тестах.
const shared = new Map<string, TinyAssets>();

/**
 * Пробы готовности и диктовка берут один экземпляр на каталог: кэш сохраняет
 * между вызовами результат сверки, и неизменённому файлу с теми же inode и
 * временами не нужно повторное чтение всего комплекта. Экземпляры для установки
 * с загрузкой создаются отдельно и не попадают сюда.
 */
export function tinyAssets(root: string): TinyAssets {
  let assets = shared.get(root);

  if (!assets) {
    if (shared.size >= 8) {
      shared.clear();
    }

    assets = new TinyAssets(root);
    shared.set(root, assets);
  }

  return assets;
}

/**
 * Готовность TinyASR не зависит от venv, CUDA и загруженных моделей Whisper.
 * Весь комплект публикуется как одна модель с закреплённой ревизией.
 */
export async function probeTiny(root: string): Promise<SpeechReadiness> {
  const cached = await tinyAssets(root).ready().catch(() => false);
  const bytes = Object.values(pack.files).reduce((total, file) => total + file.size, 0);

  return {
    environmentReady: true,
    environmentChecks: [],
    venvPython: '',
    models: [{
      modelId: pack.modelId,
      repo: pack.repo,
      revision: pack.revision,
      sizeMb: Math.ceil(bytes / 1_000_000),
      cached,
    }],
  };
}
