import { deflateRawSync, inflateRawSync } from 'node:zlib';

import type { HistoryDatabase } from './database.ts';

const ONE = 4096;
const TWO = 16384;
const THREE = 32768;
const MASK_BYTES = (ONE + TWO + THREE) / 8;
const WINDOW = 256;
const CASED = /\p{Cased}/u;
const IGNORABLE = /\p{Case_Ignorable}/u;

export interface TextIndexRow {
  pos: number;
  raw_offset: number;
  folded_offset: number;
  cased: number;
  mask: Uint8Array;
}

/**
 * Для следующего фрагмента нужен только последний значимый символ.
 * Одиночный младший суррогат не образует пару с обычной буквой.
 */
function caseOnLeft(text: string, previous: boolean) {
  let end = text.length;

  while (end) {
    const low = text.charCodeAt(end - 1);
    const high = text.charCodeAt(end - 2);
    const pair = low >= 0xdc00 && low <= 0xdfff && high >= 0xd800 && high <= 0xdbff;
    const start = end - (pair ? 2 : 1);
    const char = text.slice(start, end);

    if (!IGNORABLE.test(char)) {
      return CASED.test(char);
    }

    end = start;
  }

  return previous;
}

function two(a: number, b: number) {
  return ONE + ((a * 193 + b) & (TWO - 1));
}

function three(a: number, b: number, c: number) {
  return ONE + TWO + ((a * 19403 + b * 197 + c) & (THREE - 1));
}

function mark(mask: Buffer, key: number) {
  const byte = key >>> 3;

  mask[byte] = mask[byte]! | (1 << (key & 7));
}

/**
 * Отсутствие хотя бы одной подстроки доказывает отсутствие всего запроса.
 * Совпадение битов, включая коллизии, разрешает только точную проверку.
 * На границе фрагмента обе формы строчной сигмы допустимы для отбора.
 */
function signature(text: string) {
  const mask = Buffer.alloc(MASK_BYTES);
  const source = text.replaceAll('ς', 'σ');
  let a = 0;
  let b = 0;

  for (let i = 0; i < source.length; i++) {
    const c = source.charCodeAt(i);

    mark(mask, c & (ONE - 1));
    mark(mask, two(b, c));
    mark(mask, three(a, b, c));
    a = b;
    b = c;
  }

  return mask;
}

/**
 * Для обычного поиска проверяем все триграммы. Для прежнего маршрута
 * с более длинным запросом пропуска списка кандидатов не делаем.
 */
export function queryBits(query: string) {
  if (query.length > WINDOW) {
    return [];
  }

  const text = query.replaceAll('ς', 'σ');
  const bits: number[] = [];

  if (text.length === 1) {
    return [text.charCodeAt(0) & (ONE - 1)];
  }
  if (text.length === 2) {
    return [two(text.charCodeAt(0), text.charCodeAt(1))];
  }

  for (let i = 2; i < text.length; i++) {
    bits.push(three(text.charCodeAt(i - 2), text.charCodeAt(i - 1), text.charCodeAt(i)));
  }

  return bits;
}

function unpack(data: Uint8Array) {
  return data.byteLength === MASK_BYTES ? data : inflateRawSync(data, { maxOutputLength: MASK_BYTES });
}

/**
 * Отбрасывать можно только часть с доказанным отсутствием подстроки.
 * При пустом списке битов обязательна точная проверка.
 */
export function mayContain(data: Uint8Array, bits: number[]) {
  const mask = unpack(data);

  return bits.every((key) => mask[key >>> 3]! & (1 << (key & 7)));
}

/**
 * Битовые карты холодных фрагментов читаются отдельно от их текста.
 * Для запроса, заканчивающегося в текущей части, учитываем до 255 предыдущих
 * символов. Исходная строка и её вариант в нижнем регистре имеют свои смещения.
 */
export class TextIndex {
  private raw = 0;
  private folded = 0;
  private cased = false;
  private tail = '';
  private pos = 0;

  /**
   * Смещения относятся к началу фрагмента. Длина нижнего регистра
   * не зависит от того, какую форму получит сигма на границе.
   */
  private next(text: string) {
    const lower = text.toLowerCase();
    const entire = this.tail + lower;
    const row = {
      pos: this.pos++,
      raw_offset: this.raw,
      folded_offset: this.folded,
      cased: Number(this.cased),
      mask: signature(entire),
    };

    this.tail = entire.slice(1 - WINDOW);
    this.cased = caseOnLeft(text, this.cased);
    this.raw += text.length;
    this.folded += lower.length;

    return row;
  }

  /**
   * Внешний ключ указывает на уже записанную часть текста.
   * Удаление выполняется её каскадом в той же короткой транзакции.
   */
  insert(db: HistoryDatabase, id: number, text: string) {
    const row = this.next(text);
    const packed = deflateRawSync(row.mask, { level: 1 });

    db.run(`INSERT INTO text_lookup(message,pos,raw_offset,folded_offset,cased,mask)
      VALUES(?,?,?,?,?,?)`, id, row.pos, row.raw_offset, row.folded_offset, row.cased,
    packed.length < MASK_BYTES ? packed : row.mask);
  }

  /**
   * Ошибка индекса могла бы скрыть совпадение. Проверяем сами биты,
   * допустимы разные варианты упаковки при смене версий Node.
   */
  matches(db: HistoryDatabase, id: number, text: string) {
    const row = this.next(text);
    const saved = db.get<TextIndexRow>('SELECT * FROM text_lookup WHERE message=? AND pos=?', id, row.pos);

    return saved && row.raw_offset === saved.raw_offset && row.folded_offset === saved.folded_offset
      && row.cased === saved.cased && row.mask.equals(unpack(saved.mask));
  }
}
