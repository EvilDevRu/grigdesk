package chats

import (
	"context"
	"encoding/json"
	"path"
	"strings"
	"unicode"
	"unicode/utf8"

	"grigdesk.local/tools/client/core/internal/chat"
	"grigdesk.local/tools/client/core/platform/preview"
	"grigdesk.local/tools/client/core/platform/transport"
)

const maxVisualizationBytes = 1 << 20

// Путь относится только к серверу текущего чата. Не предлагаем открыть его
// через file:// даже при локальном подключении или отсутствии нового маршрута.
func visualizationPath(name string) bool {
	if len(name) > 4096 || !path.IsAbs(name) || path.Clean(name) != name || strings.Contains(name, "\\") {
		return false
	}
	for _, r := range name {
		if unicode.IsControl(r) || unicode.Is(unicode.Cf, r) {
			return false
		}
	}
	ext := strings.ToLower(path.Ext(name))
	return (ext == ".html" || ext == ".htm") && !strings.Contains(name, "/.state/") &&
		!strings.Contains(name, "/.git/")
}

// Браузер получает только адрес одноразового просмотра. Серверное содержимое
// не попадает в очередь QML, а ссылка из ответа сервера не становится командой.
func fetchVisualization(ctx context.Context, port int, q Query) Page {
	if port == 0 || !chat.ValidID(q.ChatID) || !visualizationPath(q.Text) {
		return Page{Error: "invalid"}
	}
	body, err := json.Marshal(map[string]string{"path": q.Text})
	if err != nil {
		return Page{Error: "invalid"}
	}
	endpoint := "/api/chat/" + q.ChatID + "/visualization"
	data, failure := transport.Request(ctx, port, "POST", endpoint, body, "application/json")
	if failure != "" {
		return Page{Error: failure}
	}
	var reply struct {
		Content string
	}
	if ctx.Err() != nil || !utf8.Valid(data) || json.Unmarshal(data, &reply) != nil ||
		len(reply.Content) == 0 || len(reply.Content) > maxVisualizationBytes ||
		strings.ContainsRune(reply.Content, 0) {
		return Page{Error: "invalid"}
	}
	url, err := preview.Open(reply.Content)
	if err != nil {
		return Page{Error: "invalid"}
	}
	return Page{PreviewURL: url}
}
