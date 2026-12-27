// Короткое имя нового чата из первого запроса. Это локальная эвристика: название
// появляется сразу и не тратит отдельный вызов модели.
const NOISE_WORDS = new Set(`
  а без бы в вам вас ведь во возможно вы где да для до если есть же за и из или к как когда
  ли мне можно можешь можете мы на надо нам не но нужно о об от по пожалуйста при про с скажи
  скажите так то у хочу что чтобы это я
  добавь добавить объясни исправь исправить напиши написать помоги покажи показать проверь
  проверить реализуй реализовать расскажи сделай сделать создай создать
  a an and can could do for from help how i in is it me need of on or please the this to want
  with would you change create explain fix implement make show write
`.trim().split(/\s+/));

// Пути, имена файлов, версии и технологии вроде C++ оставляем одним словом.
const WORD_RE = /[\p{L}\p{N}][\p{L}\p{N}+#@._/-]*/gu;

function wordsOf(text: unknown): string[] {
  return (String(text || '').slice(0, 2048).replace(/https?:\/\//giu, '').match(WORD_RE) || [])
    .map((word) => word.replace(/[./_-]+$/u, ''))
    .filter(Boolean);
}

/**
 * До трёх значимых слов из запроса. Если весь короткий запрос состоит из служебных
 * слов, возвращаем его как есть — выдумывать тему за пользователя хуже.
 */
export function chatTitleFromMessage(text: unknown): string {
  const words = wordsOf(text);

  if (!words.length) {
    return '';
  }

  const indexed = words.map((word, index) => ({ word, index }));
  const picked = indexed
    .filter(({ word }) => !NOISE_WORDS.has(word.toLocaleLowerCase('ru-RU')))
    .slice(0, 3);

  // Для короткой фразы добираем отброшенные слова, чтобы название по возможности
  // состояло хотя бы из двух слов, но сохраняло исходный порядок.
  const target = Math.min(2, indexed.length);
  const used = new Set(picked.map(({ index }) => index));

  for (const token of indexed) {
    if (picked.length >= target) {
      break;
    }
    if (!used.has(token.index)) {
      picked.push(token);
      used.add(token.index);
    }
  }

  picked.sort((a, b) => a.index - b.index);

  const title = picked.map(({ word }) => word).join(' ');

  return title.slice(0, 96).trim().replace(/^\p{Ll}/u, (letter) => letter.toLocaleUpperCase('ru-RU'));
}
