package chat

import (
	"io/fs"
	"path"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	shared "grigdesk.local/tools/shared/chat"
)

const (
	maxResults   = 20
	maxLinkLabel = 200
)

// У .ts и .mts два смысла: исходник TypeScript и видеопоток. Видео распознаётся
// только по явной подписи просмотра или скачивания, как в разборе медиа.
var (
	tsVideoLabel = regexp.MustCompile(`(?i)(?:^|[^\p{L}\p{N}])` +
		`((по)?смотреть|видео|воспроизвести|watch|video|play|mpeg[ -]?ts)(?:$|[\s:])`)
	tsSaveLabel = regexp.MustCompile(`(?i)^[^\p{L}\p{N}]*(скачать|сохранить|download|save)(?:$|[^\p{L}\p{N}])`)
)

func tsResultAllowed(value, label string) bool {
	ext := path.Ext(value)
	if !strings.EqualFold(ext, ".ts") && !strings.EqualFold(ext, ".mts") {
		return true
	}
	return tsVideoLabel.MatchString(label) || tsSaveLabel.MatchString(label)
}

// ResultLink — явно выданный агентом файл из ссылки ответа. Содержимое файла
// здесь не читается: карточке нужны только отображаемое имя, вид и путь.
type ResultLink struct {
	Path  string `json:"path"`
	Label string `json:"label"`
	Name  string `json:"name"`
	Kind  string `json:"kind"`
}

// splitScheme отделяет схему ссылки по RFC 3986: буква, затем буквы, цифры,
// плюс, дефис или точка до двоеточия. Иная запись до двоеточия схемой не считается.
func splitScheme(value string) (scheme, rest string, found bool) {
	for i := 0; i < len(value); i++ {
		c := value[i]
		switch {
		case c == ':':
			if i == 0 {
				return "", "", false
			}
			return strings.ToLower(value[:i]), value[i+1:], true
		case c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || i > 0 &&
			(c >= '0' && c <= '9' || c == '+' || c == '-' || c == '.'):
		default:
			return "", "", false
		}
	}
	return "", "", false
}

// hexValue читает одну шестнадцатеричную цифру записи %XX.
func hexValue(c byte) (byte, bool) {
	switch {
	case c >= '0' && c <= '9':
		return c - '0', true
	case c >= 'a' && c <= 'f':
		return c - 'a' + 10, true
	case c >= 'A' && c <= 'F':
		return c - 'A' + 10, true
	}
	return 0, false
}

// decodePath раскрывает %XX ровно один раз, как путь URL. Неверная запись или
// недопустимый UTF-8 означают, что адрес не является путём файла на сервере.
func decodePath(value string) (string, bool) {
	if !strings.Contains(value, "%") {
		return value, true
	}
	var out strings.Builder
	for i := 0; i < len(value); i++ {
		if value[i] != '%' {
			out.WriteByte(value[i])
			continue
		}
		if i+2 >= len(value) {
			return "", false
		}
		high, okHigh := hexValue(value[i+1])
		low, okLow := hexValue(value[i+2])
		if !okHigh || !okLow {
			return "", false
		}
		out.WriteByte(high<<4 | low)
		i += 2
	}
	decoded := out.String()
	if !utf8.ValidString(decoded) {
		return "", false
	}
	return decoded, true
}

// markdownTarget возвращает путь из назначения ссылки без net/url: чистые
// правила не зависят от сети. Схемы file и sandbox обозначают файл на сервере,
// адрес с authority, opaque-запись (file:имя), запрос или фрагмент — не результат.
func markdownTarget(destination string) string {
	destination = strings.TrimSpace(destination)
	if destination == "" || len(destination) > 8192 || strings.ContainsRune(destination, 0) ||
		strings.ContainsAny(destination, "\r\n?#") {
		return ""
	}
	value := destination
	if scheme, rest, found := splitScheme(destination); found {
		if scheme != "file" && scheme != "sandbox" {
			return ""
		}
		// file:///путь и sandbox:/путь — файл на сервере; file://host/путь
		// содержит authority, file:имя — opaque-запись, обе не являются путём.
		value = strings.TrimPrefix(rest, "//")
		if !strings.HasPrefix(value, "/") {
			return ""
		}
	} else if head, _, _ := strings.Cut(destination, "/"); strings.ContainsRune(head, ':') {
		return ""
	}
	decoded, ok := decodePath(value)
	if !ok || decoded == "" || strings.Contains(decoded, "\\") ||
		strings.IndexFunc(decoded, unicode.IsControl) >= 0 {
		return ""
	}
	value = strings.TrimPrefix(decoded, "./")
	if strings.HasPrefix(value, "/api/") {
		return ""
	}
	for _, part := range strings.Split(value, "/") {
		if part == ".." || part == ".git" || part == ".state" {
			return ""
		}
	}
	name := strings.TrimPrefix(value, "/")
	if name == "" || name == "." || !fs.ValidPath(name) || len(value) > 4096 {
		return ""
	}
	return value
}

// linkDestination читает назначение после "](" до парной закрывающей скобки.
// Угловые скобки сохраняют пробелы и скобки пути; обычный адрес завершается
// на первой скобке без вложенности.
func linkDestination(text string, start int) (string, int) {
	if start >= len(text) {
		return "", -1
	}
	if text[start] == '<' {
		offset := start + 1
		for offset < len(text) {
			if text[offset] == '>' {
				return text[start+1 : offset], offset + 1
			}
			if text[offset] == '\\' && offset+1 < len(text) {
				offset += 2
				continue
			}
			offset++
		}
		return "", -1
	}
	depth := 1
	offset := start
	for offset < len(text) {
		switch text[offset] {
		case '\\':
			offset += 2
			continue
		case '(':
			depth++
		case ')':
			depth--
			if depth == 0 {
				return text[start:offset], offset + 1
			}
		}
		offset++
	}
	return "", -1
}

// trimLinkTitle отбрасывает необязательный заголовок ссылки после пробела
// с кавычкой, сохраняя пробелы самого пути.
func trimLinkTitle(value string) string {
	value = strings.TrimSpace(value)
	if len(value) > 1 && (value[len(value)-1] == '"' || value[len(value)-1] == '\'') {
		if cut := strings.LastIndexAny(value, " \t"); cut > 0 &&
			strings.ContainsAny(value[cut+1:cut+2], "\"'") {
			return strings.TrimSpace(value[:cut])
		}
	}
	return value
}

// В вопросе нужны ссылки и вставки картинок, в списке файлов ответа — только ссылки.
// Границы охватывают всю запись, включая «!» у вставки, в байтах исходного текста.
func scanLinks(text string, question bool, visit func(start, end int, label, destination string)) {
	fenced := false
	fence := ""
	position := 0
	for raw := range strings.SplitAfterSeq(text, "\n") {
		base := position
		position += len(raw)
		line := strings.TrimRight(raw, "\r\n")
		trimmed := strings.TrimLeft(line, " ")
		if strings.HasPrefix(trimmed, "```") || strings.HasPrefix(trimmed, "~~~") {
			marker := trimmed[:3]
			if !fenced {
				fenced = true
				fence = marker
			} else if strings.HasPrefix(trimmed, fence) {
				fenced = false
				fence = ""
			}
			continue
		}
		if fenced {
			continue
		}
		for offset := 0; offset < len(line); offset++ {
			// Пример синтаксиса внутри строки кода не запрашивает файл.
			if question && line[offset] == '`' {
				if end := strings.IndexByte(line[offset+1:], '`'); end >= 0 {
					offset += end + 1
				}
				continue
			}
			if line[offset] != '[' {
				continue
			}
			start := offset
			if offset > 0 && line[offset-1] == '!' {
				if !question {
					continue
				}
				start--
			}
			if start > 0 && line[start-1] == '\\' {
				continue
			}
			close := strings.IndexByte(line[offset+1:], ']')
			if close < 0 {
				break
			}
			close += offset + 1
			if close+1 >= len(line) || line[close+1] != '(' {
				continue
			}
			destination, end := linkDestination(line, close+2)
			if end < 0 {
				continue
			}
			if question && line[close+2] == '<' {
				if end >= len(line) || line[end] != ')' {
					continue
				}
				end++
			}
			visit(base+start, base+end, strings.TrimSpace(line[offset+1:close]), trimLinkTitle(destination))
			offset = end - 1
		}
	}
}

// ResultPath проверяет одну ссылку из Markdown для клиента Qt. Внутренний
// адрес grigdesk-result создаётся только для поддерживаемого файла на сервере.
func ResultPath(source, label string) string {
	value := markdownTarget(strings.TrimSpace(source))
	if value == "" || shared.ResultKind(path.Base(value)) == "" {
		return ""
	}
	if !tsResultAllowed(value, label) {
		return ""
	}
	return value
}

// extractResults находит явные Markdown-ссылки на поддерживаемые файлы.
// Одинаковые пути схлопываются, порядок первого упоминания сохраняется.
func extractResults(text string) []ResultLink {
	if text == "" || len(text) > 256*1024 {
		return nil
	}
	seen := map[string]bool{}
	links := make([]ResultLink, 0, 4)
	scanLinks(text, false, func(_, _ int, label, destination string) {
		if len(links) >= maxResults {
			return
		}
		value := markdownTarget(destination)
		if value == "" || seen[value] {
			return
		}
		name := path.Base(value)
		kind := shared.ResultKind(name)
		if kind == "" {
			return
		}
		if !tsResultAllowed(value, label) {
			return
		}
		seen[value] = true
		if runes := []rune(label); len(runes) > maxLinkLabel {
			label = string(runes[:maxLinkLabel]) + "…"
		}
		links = append(links, ResultLink{Path: value, Label: label, Name: name, Kind: kind})
	})
	return links
}
