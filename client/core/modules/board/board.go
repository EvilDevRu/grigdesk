// Package board обслуживает внешнюю доску. Данные трекера не используются
// как номер задачи конвейера или аргументы команд другого модуля.
package board

import (
	"context"
	_ "embed"
	"strings"

	"grigdesk.local/tools/client/core/platform/api"
)

//go:embed demo.json
var demo []byte

type Task struct {
	Title  string `json:"title"`
	Status string `json:"statusLabel"`
}

// Load отдаёт карточки в порядке основного источника. Ограничиваем ответ
// публичными полями, сохраняя различие между пустой доской и неверным ответом.
func Load(ctx context.Context, port int) api.Page[[]Task] {
	var payload struct{ Tasks []Task }
	if err := api.Read(ctx, port, "/api/tracker/dashboard", demo, &payload); err != "" {
		return api.Page[[]Task]{Error: err}
	}
	if payload.Tasks == nil {
		return api.Page[[]Task]{Error: "invalid"}
	}
	for _, task := range payload.Tasks {
		if strings.TrimSpace(task.Title) == "" && strings.TrimSpace(task.Status) == "" {
			return api.Page[[]Task]{Error: "invalid"}
		}
	}

	return api.Page[[]Task]{Rows: payload.Tasks}
}
