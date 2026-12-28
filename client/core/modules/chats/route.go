package chats

import (
	"context"
	"encoding/json"
	"regexp"

	"grigdesk.local/tools/client/core/internal/chat"
)

const routePurpose = "route-editor"

var routeProfile = regexp.MustCompile("^[a-z0-9][a-z0-9_-]{0,40}$")

// Назначение диалога и его идентификатор связывает сервер. Даже при
// восстановлении архива проверяем владельца до показа первой реплики.
func openRouteChat(ctx context.Context, port int, q Query) Page {
	if port == 0 || !routeProfile.MatchString(q.RouteProfile) {
		return Page{Error: "invalid"}
	}
	body := object{"purpose": routePurpose, "profile": q.RouteProfile}
	var data json.RawMessage
	if failure := write(ctx, port, "POST", "/api/chat/store/ensure?window=1", body, &data); failure != "" {
		return Page{Error: failure}
	}
	var info struct{ Chat struct{ ID string } }
	if json.Unmarshal(data, &info) != nil || !chat.ValidID(info.Chat.ID) {
		return Page{Error: "invalid"}
	}
	q.ChatID = info.Chat.ID
	return decodeHistory(data, q)
}
