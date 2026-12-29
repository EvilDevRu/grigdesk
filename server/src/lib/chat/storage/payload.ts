import type { ChatMessage } from '../historyStore.ts';
import type { HistoryDatabase } from './database.ts';
import type { StepRange } from './steps.ts';
import { readSteps } from './steps.ts';
import { stepReference } from './stepWindows.ts';
import { TextIndex } from './textIndex.ts';

export interface MessageRow extends StepRange {
  id: number;
  pos: number;
  tape: number;
  content: string;
  text_json: string | null;
  large: number;
  legacy_reply: number | null;
  linked: number;
  role: string;
  kind: string;
  turn: string;
  run: string;
  replica: string;
  stable: string;
  block: number;
  seq: number | null;
  abandoned: number;
  sending: number;
  preview: string;
  reply: number;
  size: number;
  digest: string;
  prefix: string;
}

/**
 * Короткие поля и подстановки записываются с исходным порядком ключей.
 * Старые данные со значением null не превращаются в пустой список.
 */
export function splitMessage(message: ChatMessage) {
  const content = { ...message };
  const text = JSON.stringify(content.text) ?? null;
  const attachments = Array.isArray(content.attachments) ? content.attachments : [];

  if (text !== null) {
    content.text = null;
  }
  if (Array.isArray(content.steps)) {
    content.steps = [];
  }
  if (attachments.length) {
    content.attachments = [];
  }

  return {
    content: JSON.stringify(content),
    text,
    attachments,
  };
}

/**
 * Только выдача истории и проверка миграции восстанавливают вложенные поля.
 * Большое тело текста выдаётся частями через messageParts, в строке остаётся начало.
 */
export function materialize(db: HistoryDatabase, row: MessageRow, skipSteps = false): ChatMessage {
  const message: ChatMessage = JSON.parse(row.content);

  db.reads.messages++;
  db.reads.bytes += Buffer.byteLength(row.content) + Buffer.byteLength(row.text_json ?? '');

  if (row.text_json !== null) {
    message.text = JSON.parse(row.text_json);
  }
  if (Array.isArray(message.attachments)) {
    const attachments = db.rows<{ data: string }>(
      'SELECT data FROM attachments WHERE message=? ORDER BY pos', row.id,
    );

    for (const { data } of attachments) {
      message.attachments.push(JSON.parse(data));
    }
  }
  if (Array.isArray(message.steps) && !skipSteps) {
    message.steps = readSteps(db, stepReference(db, row));
  }

  return message;
}

/**
 * Поток выдаёт экранированное содержимое строки без крайних кавычек.
 * Непрерывность позиций проверяем и при экспорте, и при повторном чтении.
 */
export function* textParts(db: HistoryDatabase, id: number) {
  const rows = db.rows<{ part: string; pos: number }>(
    'SELECT part,pos FROM text_chunks WHERE message=? ORDER BY pos', id,
  );
  let next = 0;

  for (const { part, pos } of rows) {
    if (pos !== next++) {
      throw new Error('В тексте истории отсутствует часть.');
    }

    db.reads.bytes += Buffer.byteLength(part);

    yield part;
  }

  if (!next) {
    throw new Error('Отсутствует текст истории.');
  }
}

/**
 * Подтверждение доставки требует посимвольного совпадения. В строке
 * большого сообщения хранится только короткое начало для карточки.
 */
export function sameText(db: HistoryDatabase, row: MessageRow, message: ChatMessage, expected: unknown) {
  if (!row.large) {
    return message.text === expected;
  }
  if (typeof expected !== 'string' || typeof message.text !== 'string'
    || !expected.startsWith(message.text)) {
    return false;
  }

  let offset = 0;

  for (const raw of textParts(db, row.id)) {
    const part: string = JSON.parse('"' + raw + '"');

    if (!expected.startsWith(part, offset)) {
      return false;
    }

    offset += part.length;
  }

  return offset === expected.length;
}

/**
 * Восстанавливаем JSON.stringify одного сообщения. Разрыв возможен
 * только внутри длинного text, между завершёнными escape-последовательностями.
 */
export function* messageParts(
  db: HistoryDatabase, message: ChatMessage, largeId?: number, skipTextPrefix = 0,
  observeText?: (chunk: string) => void,
) {
  if (!largeId) {
    yield JSON.stringify(message);

    return;
  }

  yield '{';

  let separator = '';

  for (const [key, value] of Object.entries(message)) {
    yield separator + JSON.stringify(key) + ':';

    if (key === 'text') {
      yield '"';

      for (const part of textParts(db, largeId)) {
        observeText?.(part);
        yield part.slice(skipTextPrefix);
        skipTextPrefix = 0;
      }

      yield '"';
    } else {
      yield JSON.stringify(value);
    }

    separator = ',';
  }

  yield '}';
}

/**
 * Выделяем следующий rowid внутри пишущей транзакции. Отложенный FK
 * будет проверен, когда конец сообщения уже прочитан и создана строка родителя.
 */
export function textSink(db: HistoryDatabase) {
  let id: number | undefined;
  let index: TextIndex | undefined;
  let next = 0;

  return {
    /**
     * Декодированное значение уже есть у сканера. Индекс рассчитываем
     * на нём, не разбирая экранированную строку второй раз.
     */
    append(part: string, value: string) {
      index ??= new TextIndex();
      id ??= Number(db.get('SELECT coalesce(max(id),0)+1 AS id FROM messages')!.id);

      db.run('INSERT INTO text_chunks(message,pos,part) VALUES(?,?,?)', id, next++, part);
      index.insert(db, id, value);
    },
    /**
     * Передаём идентификатор частей при вставке их сообщения.
     * Следующая реплика начинает собственную нумерацию с нуля.
     */
    take() {
      const current = id;

      id = undefined;
      index = undefined;
      next = 0;

      return current;
    },
  };
}
