package chat

import (
	"encoding/base64"
	"strings"

	shared "grigdesk.local/tools/shared/chat"
)

// encodedImage узнаёт также обрезанные данные старых шагов, чтобы они
// не попали в подпись действия или подсказку текущего вызова.
func encodedImage(value string) bool {
	return strings.EqualFold(value[:min(len(value), 11)], "data:image/") ||
		strings.HasPrefix(value, "iVBORw0KGgo") || strings.HasPrefix(value, "/9j/") ||
		strings.HasPrefix(value, "R0lGOD") || strings.HasPrefix(value, "UklGR")
}

// Для значка достаточно первых 12 байт. Полное декодирование выполняет
// провайдер изображений Qt только при раскрытии шага, вне потока интерфейса.
func inlineImage(value string) string {
	value = strings.TrimSpace(value)
	if !encodedImage(value) || len(value) > base64.StdEncoding.EncodedLen(10_000_000)+64 {
		return ""
	}
	header, payload, found := strings.Cut(value, ",")
	if !found {
		payload = value
	}
	if len(payload) < 16 || strings.HasSuffix(payload, "…") {
		return ""
	}
	data, err := base64.StdEncoding.DecodeString(payload[:16])
	if err != nil || len(data) != 12 {
		return ""
	}

	head := string(data)
	var kind string
	switch {
	case strings.HasPrefix(head, "\x89PNG\r\n\x1a\n"):
		kind = "png"
	case strings.HasPrefix(head, "\xff\xd8\xff"):
		kind = "jpeg"
	case strings.HasPrefix(head, "GIF87a"), strings.HasPrefix(head, "GIF89a"):
		kind = "gif"
	case head[:4] == "RIFF" && head[8:] == "WEBP":
		kind = "webp"
	default:
		return ""
	}
	prefix := "data:image/" + kind + ";base64"
	if found && header == prefix {
		return value
	}
	if found && !strings.EqualFold(header, prefix) &&
		!(kind == "jpeg" && strings.EqualFold(header, "data:image/jpg;base64")) {
		return ""
	}
	return prefix + "," + payload
}

// У рабочего инструмента картинка объявлена отдельно. Путь из sub или
// заголовка читаем только у действий с изображениями и чтения файлов.
func actionImage(step Step) string {
	source := strings.TrimSpace(step.ImagePath)
	if source == "" && imageTool(step.Name) {
		source = strings.TrimSpace(step.Sub)
		if source == "" && step.Name == "Read" {
			source = strings.TrimSpace(step.Title)
		}
	}
	if encodedImage(source) {
		return inlineImage(source)
	}
	return imageFile(source)
}

// WindowsImagePath выделяет букву диска сервера до разбора схемы URL.
// Признак диска сохраняется при отказе, чтобы другой разбор не принял
// недопустимое имя. Декодируем оставшийся путь ровно один раз.
func WindowsImagePath(source string) (string, bool) {
	const prefix = "file:///"
	if len(source) >= len(prefix) && strings.EqualFold(source[:len(prefix)], prefix) {
		source = source[len(prefix):]
	}
	if len(source) < 2 || source[1] != ':' ||
		!(source[0] >= 'a' && source[0] <= 'z' || source[0] >= 'A' && source[0] <= 'Z') {
		return "", false
	}

	name := strings.ReplaceAll(source[2:], "\\", "/")
	if !strings.HasPrefix(name, "/") || strings.HasPrefix(name, "//") {
		return "", true
	}
	// После диска api — обычный каталог, а не адрес обработчика сервера.
	// Проверка относительной части не должна принять новый корень или схему.
	file := markdownTarget(name[1:])
	if strings.HasPrefix(file, "/") || strings.ContainsRune(file, ':') || shared.ResultKind(file) != "image" {
		return "", true
	}
	return source[:2] + "/" + file, true
}

// Для шагов и вопросов допустимы только локальные пути и токены вложений.
// Схема file тоже обозначает файл на стороне сервера разговора.
func imageFile(source string) string {
	if source == "" {
		return ""
	}

	if file, windows := WindowsImagePath(source); windows {
		if file == "" {
			return ""
		}
		return source
	}
	if scheme, _, ok := splitScheme(source); ok && scheme != "file" {
		return ""
	}
	file := markdownTarget(source)
	if token, ok := strings.CutPrefix(source, AttachmentPrefix); ok {
		file = markdownTarget(token)
		if strings.Contains(file, "/") {
			return ""
		}
	}
	if shared.ResultKind(file) != "image" {
		return ""
	}
	return source
}

func imageTool(name string) bool {
	switch name {
	case "Read", "GenerateImage", "imageGeneration", "image_generation", "read_image", "view_image":
		return true
	}
	return false
}

// QuestionImage хранит только данные превью. Адрес проверяется повторно
// при запросе через маршрут изображений чата.
type QuestionImage struct {
	Path     string `json:"path"`
	Alt      string `json:"alt"`
	Deferred bool   `json:"deferred,omitempty"`
}

// QuestionPictures отделяет изображения от подписи для показа анкеты.
// Без картинок отдельная подпись не нужна, окно покажет исходный вопрос.
func QuestionPictures(text string) (string, []QuestionImage) {
	if len(text) > 256*1024 || !strings.Contains(text, "](") {
		return "", nil
	}

	var caption strings.Builder
	var pictures []QuestionImage
	last := 0
	scanLinks(text, true, func(start, end int, label, destination string) {
		if len(pictures) >= maxResults {
			return
		}
		source := imageFile(destination)
		if source == "" {
			return
		}

		caption.WriteString(text[last:start])
		if text[start] == '[' {
			// Текст ссылки входит во фразу. Не повторяем её часть под картинкой.
			caption.WriteString(label)
			label = ""
		}
		last = end
		pictures = append(pictures, QuestionImage{
			Path:     source,
			Alt:      label,
			Deferred: len(pictures) >= 4,
		})
	})
	if len(pictures) == 0 {
		return "", nil
	}

	caption.WriteString(text[last:])
	return strings.TrimSpace(caption.String()), pictures
}
