import { IN_TURN_ATTACHMENT_LIMIT } from '../../../../shared/chat/chatInTurnContracts.ts';
import type { DeepSeekPromptImage } from '../deepseek/serverClient.ts';
import { readChatImage } from '../chat/chatImages.ts';

const MAX_TOTAL_BYTES = 32 * 1024 * 1024;

/**
 * Первое сообщение и уточнение используют одну проверку корня и байтов.
 * Harness получает медиа как отдельную часть запроса модели.
 */
export async function readQwenImages(
  paths: readonly string[],
  root: string | undefined,
  signal?: AbortSignal,
): Promise<DeepSeekPromptImage[]> {
  if (paths.length > IN_TURN_ATTACHMENT_LIMIT) {
    throw new Error(`Qwen: можно приложить не больше ${IN_TURN_ATTACHMENT_LIMIT} изображений.`);
  }

  if (paths.length && !root) {
    throw new Error('Qwen: каталог вложений недоступен. Повторно приложите изображения.');
  }

  const content: DeepSeekPromptImage[] = [];
  let totalBytes = 0;

  for (const requested of paths) {
    signal?.throwIfAborted();

    const image = await readChatImage({ cwd: root!, requested });

    if ('error' in image) {
      if (image.status === 413) {
        throw new Error('Qwen: размер изображения превышает 10 МБ.');
      }

      throw new Error('Qwen: изображение недоступно или имеет неподдерживаемый формат. '
        + 'Повторно приложите PNG, JPEG, GIF или WebP.');
    }

    totalBytes += image.bytes.length;

    if (totalBytes > MAX_TOTAL_BYTES) {
      throw new Error('Qwen: общий размер изображений превышает 32 МиБ.');
    }

    content.push({
      type: 'image',
      mediaType: image.type,
      data: image.bytes.toString('base64'),
    });
  }

  signal?.throwIfAborted();

  return content;
}
