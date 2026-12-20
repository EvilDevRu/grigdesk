// Package sandboxes связывает клиент с реестром стендов и журналом выбранного сервера.
// Клиент передаёт серверу только объявленные команды, сам скрипты профиля не запускает.
package sandboxes

import (
	"context"
	_ "embed"
	"strings"

	"grigdesk.local/tools/client/core/platform/api"
)

//go:embed demo.json
var demo []byte

type Stand struct {
	Task    string `json:"task"`
	Profile string `json:"profile"`
}

// Load сохраняет пару из профиля и номера стенда. Одинаковые номера
// у двух разных профилей должны остаться отдельными строками.
func Load(ctx context.Context, port int) api.Page[[]Stand] {
	var payload struct{ Sandboxes []Stand }
	if err := api.Read(ctx, port, endpoint, demo, &payload); err != "" {
		return api.Page[[]Stand]{Error: err}
	}
	if payload.Sandboxes == nil {
		return api.Page[[]Stand]{Error: "invalid"}
	}
	for _, stand := range payload.Sandboxes {
		if strings.TrimSpace(stand.Task) == "" || strings.TrimSpace(stand.Profile) == "" {
			return api.Page[[]Stand]{Error: "invalid"}
		}
	}

	return api.Page[[]Stand]{Rows: payload.Sandboxes}
}
