package application

import (
	"context"
	"encoding/json"
	"time"

	"grigdesk.local/tools/client/core/platform/connection"
)

type widgetData struct {
	State   string `json:"state"`
	Running *int   `json:"running,omitempty"`
	Waiting *int   `json:"waiting,omitempty"`
	Stalled *int   `json:"stalled,omitempty"`
}

// PipelineWidget получает только три счётчика. Текст ответа сервера,
// внутренние причины ошибок и идентификаторы никогда не попадают в RemoteViews.
func PipelineWidget(dir string, identity string) string {
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer cancel()

	data, failure := connection.ReadSelected(ctx, dir, identity, "/api/factory/widget-summary", 4096)
	result, _ := json.Marshal(widgetSummary(data, failure))
	return string(result)
}

// Имя состояния выбирает само приложение. В частности, отсутствие поля отличается
// от нулевого счётчика, а сервер не может навязать текст системного уведомления.
func widgetSummary(data []byte, failure string) widgetData {
	switch failure {
	case "noMachine":
		return widgetData{State: "widgetNoMachine"}
	case "keyringUnavailable":
		return widgetData{State: "widgetUnlock"}
	case "access", "unpaired", "identityMismatch", "profilesUnavailable", "identityMissing":
		return widgetData{State: "widgetPair"}
	case "invalid", "expired", "incompatible":
		return widgetData{State: "widgetUpdate"}
	case "":
		var reply widgetData
		if json.Unmarshal(data, &reply) == nil && validCount(reply.Running) &&
			validCount(reply.Waiting) && validCount(reply.Stalled) {
			reply.State = "ok"
			return reply
		}
	}
	return widgetData{State: "widgetOffline"}
}

func validCount(count *int) bool {
	return count != nil && *count >= 0 && *count < 1_000_000_000
}
