import type { DeepSeekPromptImage } from '../deepseek/serverClient.ts';
import { readQwenImages } from './promptImages.ts';

type QwenImageReader = (
  paths: readonly string[],
  root: string | undefined,
  signal?: AbortSignal,
) => Promise<DeepSeekPromptImage[]>;

/**
 * Одна проверка вложений для первого сообщения и уточнения активного хода.
 * Модель без ввода изображений получает подсказку [Вложения] с путями, но не байты:
 * картинку разберёт grigdesk_vision, а не собственное зрение модели.
 */
export function qwenImageReader(
  imagesEnabled: boolean,
  root: string | undefined,
  signal?: AbortSignal,
  read: QwenImageReader = readQwenImages,
) {
  return (paths: readonly string[]): Promise<DeepSeekPromptImage[]> => {
    if (!imagesEnabled || !paths.length) {
      return Promise.resolve([]);
    }

    return read(paths, root, signal);
  };
}

export interface QwenTurnAttachmentInput {
  imagesEnabled: boolean;
  paths: readonly string[];
  root: string | undefined;
  signal?: AbortSignal;
  read?: QwenImageReader;
}

/**
 * Возвращает части запроса и тот же ридер для уточнения в активном ходе.
 * Отказ текстовой модели здесь не прерывает ход: подсказка уже в сообщении,
 * а рабочий инструмент grigdesk_vision получает ту же картинку по пути.
 */
export async function qwenTurnAttachments({
  imagesEnabled, paths, root, signal, read = readQwenImages,
}: QwenTurnAttachmentInput) {
  const readImages = qwenImageReader(imagesEnabled, root, signal, read);

  return {
    promptImages: await readImages(paths),
    readSteerImages: readImages,
  };
}
