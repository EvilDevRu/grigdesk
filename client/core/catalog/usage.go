package catalog

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"grigdesk.local/tools/client/core/internal/directory"
	"grigdesk.local/tools/client/core/platform/api"
	"grigdesk.local/tools/client/core/platform/transport"
)

type UsageQuery struct {
	Kind       string
	ProviderID string
}

type readings = map[string]directory.Usage

// В запросе замера и в событии смены профиля ожидается один исполнитель.
// Пробелы по краям означают ошибку, а не повод подменить идентификатор.
func validProviderID(id string) bool {
	return id != "" && strings.TrimSpace(id) == id && len(id) <= 128
}

// Время старта локального CLI при ручной проверке может превышать
// общий срок чтения страницы. Кэш при открытии не требует такого ожидания.
// Стартовая проверка тоже будит CLI, поэтому живёт по тому же сроку.
func UsageTimeout(query UsageQuery) time.Duration {
	if query.Kind == "refresh" || query.Kind == "check" {
		return time.Minute
	}

	return 15 * time.Second
}

// Вход в панель всегда пассивный, даже при включённом опросе на сервере.
// Пустой идентификатор не должен превращать ручную проверку в массовую.
// Стартовая проверка `check` активная: сервер сам решает, мерить ли устаревшие
// квоты по своей политике автообновления, и возвращает полную карту снимков.
func Usage(ctx context.Context, port int, query UsageQuery) api.Page[readings] {
	id := query.ProviderID
	switch query.Kind {
	case "list", "check":
		if id != "" {
			return api.Page[readings]{Error: "invalid"}
		}
	case "refresh":
		if !validProviderID(id) {
			return api.Page[readings]{Error: "invalid"}
		}
	default:
		return api.Page[readings]{Error: "invalid"}
	}

	if port == 0 {
		return sampleUsage(id)
	}

	var raw []byte
	var failure string
	if id == "" {
		path := "/api/providers/usage?cached=1"
		if query.Kind == "check" {
			path = "/api/providers/usage"
		}
		raw, failure = transport.Get(ctx, port, path)
	} else {
		body, _ := json.Marshal(map[string]string{"providerId": id})
		raw, failure = transport.Request(ctx, port, "POST", "/api/providers/usage/refresh",
			body, "application/json")
	}
	if failure != "" {
		return api.Page[readings]{Error: failure}
	}

	var reply struct {
		Usage map[string]json.RawMessage
	}
	if json.Unmarshal(raw, &reply) != nil || reply.Usage == nil {
		return api.Page[readings]{Error: "invalid"}
	}

	// Оба маршрута возвращают полную карту. После ручной проверки
	// соседние строки не должны потерять состояние из-за чужого ответа.
	rows := make(readings)
	for key, data := range reply.Usage {
		if id == "" || key == id {
			rows[key] = directory.ReadUsage(key, data)
		}
	}

	return api.Page[readings]{Rows: rows}
}
