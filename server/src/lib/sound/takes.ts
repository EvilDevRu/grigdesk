import { contractDecoders } from '../../../../shared/lib/contractDecoders.ts';
import { SoundError } from './errors.ts';

export const TAKE_ID = /^[a-f0-9]{32}$/u;
export const MAX_BYTES = 64 * 1024 * 1024;
export const MAX_SECONDS = 300;
export const MAX_TAKES = 128;
export const BARS = 160;

function invalid(): never {
  throw new SoundError('library_error', 500);
}

const { boolean, listOf, nonemptyText, objectOf, oneOf, positiveInteger, text, wholeNumber }
  = contractDecoders(invalid);

const source = {
  kind: oneOf('speech', 'effect', 'music'),
  title: nonemptyText,
  engine: nonemptyText,
  voice: text,
  pace: text,
  language: text,
  warning: boolean,
};

const take = objectOf({
  ...source,
  id: nonemptyText,
  saved: boolean,
  createdAt: nonemptyText,
  size: positiveInteger,
  durationMs: positiveInteger,
  peaks: listOf(wholeNumber),
});

export type Take = ReturnType<typeof take>;
export type TakeSource = Pick<Take, keyof typeof source>;

/**
 * Проверяем всю карточку до любой записи и платного вызова. В ответ клиенту
 * и в сохранённую сцену попадут только объявленные поля с корректными уровнями.
 */
export function readTakes(input: unknown): Take[] {
  if (!Array.isArray(input) || input.length > MAX_TAKES) {
    invalid();
  }

  const seen = new Set<string>();

  return input.map((value, index) => {
    const item = take(value, 'takes.' + index);

    if (!TAKE_ID.test(item.id) || seen.has(item.id)
      || item.size < 44 || item.size > MAX_BYTES || item.durationMs > MAX_SECONDS * 1000
      || !Number.isFinite(Date.parse(item.createdAt))
      || (item.engine !== 'chat' && (item.kind !== 'speech'
        || !['qwen-token', 'qwen-studio', 'silero', 'piper'].includes(item.engine)))
      || item.peaks.length !== BARS || item.peaks.some((peak) => peak > 100)) {
      invalid();
    }

    seen.add(item.id);

    return item;
  });
}
