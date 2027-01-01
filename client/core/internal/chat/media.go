package chat

import (
	"path"
	"strings"
	"unicode"
	"unicode/utf8"

	shared "grigdesk.local/tools/shared/chat"
)

const AttachmentPrefix = "/api/chat/attachment/"

// MediaFile передаёт интерфейсу только проверенный адрес вложения и вид
// из общего каталога. Неоднозначный WebM остаётся в плеере с поддержкой видео.
type MediaFile struct {
	Path string `json:"path"`
	Kind string `json:"kind"`
}

// На границе загрузки заново проверяем уже декодированное имя. Только ссылка
// загрузчика чата может стать маршрутом API и только с одним сегментом имени.
func ValidMediaName(name string) bool {
	first, _, _ := strings.Cut(name, "/")
	if len(name) > 4096 || !utf8.ValidString(name) ||
		shared.AudioMIME(name) == "" && shared.VideoMIME(name) == "" ||
		path.Clean(name) != name || strings.Contains(name, "\\") ||
		strings.HasPrefix(name, "../") || strings.Contains(first, ":") {
		return false
	}
	for _, r := range name {
		if unicode.IsControl(r) || unicode.Is(unicode.Cf, r) {
			return false
		}
	}
	for _, part := range strings.Split(name, "/") {
		if part == ".git" || part == ".state" {
			return false
		}
	}
	if strings.HasPrefix(name, "/api/") {
		token, ok := strings.CutPrefix(name, AttachmentPrefix)
		return ok && !strings.Contains(token, "/")
	}
	return true
}

// Вложение с подписью должно указывать на файл того же формата.
// В окно передаём только односегментный адрес загрузчика без пути на диске.
func mediaAttachment(token, name string) MediaFile {
	if path.Base(name) != name || !ValidMediaName(name) || !strings.EqualFold(path.Ext(token), path.Ext(name)) {
		return MediaFile{}
	}
	source := AttachmentPrefix + token
	if !ValidMediaName(source) {
		return MediaFile{}
	}
	return MediaFile{Path: source, Kind: shared.ResultKind(name)}
}
