package chats

import (
	"context"
	"net/url"
	"path"
	"strings"
	"unicode"

	"grigdesk.local/tools/client/core/internal/chat"
	"grigdesk.local/tools/client/core/platform/transport"
)

// Путь из Markdown становится значением параметра на текущем сервере.
// Даже file:/// не открывает файл на устройстве, именованный маршрут допускает
// лишь отдельный токен загруженного вложения без вложенных каталогов.
func imagePath(id, source string) string {
	if !chat.ValidID(id) || len(source) > 8192 {
		return ""
	}
	if name, windows := chat.WindowsImagePath(source); windows {
		if name == "" {
			return ""
		}
		return "/api/chat/" + id + "/image?path=" + url.QueryEscape(name)
	}
	u, err := url.Parse(source)
	if err != nil || u.Host != "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" ||
		u.ForceQuery || u.Opaque != "" || u.Scheme != "" && u.Scheme != "file" {
		return ""
	}

	name := u.Path
	if strings.HasPrefix(name, "//") || strings.Contains(name, "\\") ||
		strings.IndexFunc(name, unicode.IsControl) >= 0 || strings.Contains("/"+name+"/", "/../") {
		return ""
	}
	switch strings.ToLower(path.Ext(name)) {
	case ".png", ".jpg", ".jpeg", ".gif", ".webp":
	default:
		return ""
	}

	if strings.HasPrefix(name, "/api/") {
		token, ok := strings.CutPrefix(name, chat.AttachmentPrefix)
		if !ok || strings.Contains(token, "/") || u.Scheme != "" {
			return ""
		}
		return chat.AttachmentPrefix + url.PathEscape(token)
	}
	return "/api/chat/" + id + "/image?path=" + url.QueryEscape(name)
}

// Чтение идёт отдельно от курсора истории, только для открытого подключения.
// Текст отказа и локальное имя не передаются в сообщение об ошибке.
func fetchImage(ctx context.Context, port int, q Query) Page {
	endpoint := imagePath(q.ChatID, q.Text)
	if port == 0 || endpoint == "" {
		return Page{Error: "invalid"}
	}
	data, failure := transport.Raster(ctx, port, endpoint)
	return Page{
		Image: data,
		Error: failure,
	}
}
