import type { HistoryDatabase } from './database.ts';

const SEP = '\x01';

/**
 * После разделения по кодовым точкам триграммы FTS5 представляют либо
 * букву между разделителями, либо пару букв с разделителем посередине.
 * Исходный разделитель в тексте допустим, лишнего кандидата отсеет indexOf.
 */
function interleave(text: string) {
  const lower = text.toLowerCase().replaceAll('\0', ' ');
  let value = SEP;

  for (let start = 0; start < lower.length;) {
    let end = Math.min(start + 16384, lower.length);

    if (end < lower.length && /[\ud800-\udbff]/.test(lower[end - 1]!)) {
      end--;
    }

    value += lower.slice(start, end).replace(/./gsu, '$&' + SEP);
    start = end;
  }

  return value;
}

/**
 * Текст шага, команда, контекст и имя вложения не являются репликой.
 * FTS5 сохраняет только индекс. Длинные тексты из частей имеют свою карту.
 */
export function indexText(db: HistoryDatabase, id: number, message: Record<string, unknown>, large: boolean) {
  const text = String(message.text || '');

  if (db.searchable && !large && text) {
    db.run('INSERT INTO search_terms(rowid,text) VALUES(?,?)', id, interleave(text));
  }
}

/**
 * Отбираем пары по всей длине запроса, чтобы не читать все строки
 * с частым началом. Каждый токен передаётся как фраза без операторов MATCH.
 * Неоднозначные символы пропускаем, точная проверка также учитывает их.
 */
export function searchTerms(query: string, limit = 24) {
  const chars = Array.from(query.slice(0, 512));
  const last = Math.max(0, chars.length - 2);
  const count = Math.min(limit, last + 1);
  const terms = new Set<string>();

  for (let i = 0; chars.length && i < count; i++) {
    const start = count === 1 ? 0 : Math.round(last * i / (count - 1));
    const term = chars.length === 1 ? SEP + chars[0] + SEP : chars[start]! + SEP + chars[start + 1]!;

    if (!/[\0\uD800-\uDFFF]/u.test(term)) {
      terms.add('"' + term.replaceAll('"', '""') + '"');
    }
  }

  return [...terms].join(' AND ');
}

/**
 * Штатная проверка SQLite не видит исходного текста contentless-таблицы.
 * Сверяем само присутствие строки и несколько пар адресным запросом при
 * глубокой проверке. Полный текст сообщения покрывает отдельный SHA-256.
 */
export function verifySearchRow(db: HistoryDatabase, id: number, text: string, deep: boolean) {
  if (!db.searchable) {
    return true;
  }
  if (!text || !deep) {
    return !!text === !!db.get('SELECT 1 FROM search_terms WHERE rowid=?', id);
  }

  const terms = searchTerms(text.toLowerCase(), 3);

  return terms ? !!db.get('SELECT 1 FROM search_terms WHERE rowid=? AND search_terms MATCH ?', id, terms)
    : !!db.get('SELECT 1 FROM search_terms WHERE rowid=?', id);
}
