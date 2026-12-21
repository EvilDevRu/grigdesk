package docker

import (
	"context"
	"encoding/json"
	"slices"
	"time"

	"grigdesk.local/tools/client/core/platform/api"
	"grigdesk.local/tools/client/core/platform/terminal"
	"grigdesk.local/tools/client/core/platform/transport"
)

const prefix = "/api/docker/"

type Query struct {
	Kind      string
	Target    string
	ID        string
	Action    string
	Confirmed bool
	Force     bool
	Targets   []string
	AllImages bool
}

// Проект может содержать несколько долгих остановок подряд. По истечении
// срока операция на сервере могла продолжиться, повторять её автоматически нельзя.
func Timeout(q Query) time.Duration {
	switch {
	case q.Kind == "action" && q.Target == "projects":
		return 5 * time.Minute
	case q.Kind == "usage" || q.Kind == "prune":
		return 2 * time.Minute
	default:
		return 45 * time.Second
	}
}

// Команда, путь и тело собираются здесь. Подтверждение обязательно и для
// автономного примера. Принудительного удаления и снятия томов вместе с
// контейнером нет, Force служит только для пересчёта занимаемого места.
func (q Query) valid() bool {
	if q.Force && q.Kind != "usage" || q.Kind != "prune" && (len(q.Targets) > 0 || q.AllImages) {
		return false
	}
	switch q.Kind {
	case "list", "usage":
		return true
	case "inspect":
		return objectID.MatchString(q.ID)
	}
	if !q.Confirmed {
		return false
	}
	switch q.Kind {
	case "action":
		common := slices.Contains([]string{"start", "stop", "restart"}, q.Action)
		if q.Target == "projects" {
			return common && resourceName.MatchString(q.ID)
		}
		return q.Target == "containers" && objectID.MatchString(q.ID) &&
			(common || slices.Contains([]string{"pause", "unpause", "kill"}, q.Action))
	case "remove":
		switch q.Target {
		case "containers", "networks":
			return objectID.MatchString(q.ID)
		case "volumes":
			return resourceName.MatchString(q.ID)
		case "images":
			return imageID.MatchString(q.ID)
		}
	case "prune":
		if len(q.Targets) == 0 || q.AllImages && !slices.Contains(q.Targets, "images") {
			return false
		}
		for i, t := range q.Targets {
			if !slices.Contains(targets, t) || slices.Contains(q.Targets[:i], t) {
				return false
			}
		}
		return true
	}
	return false
}

var failures = map[string]string{
	"plugin_disabled":      "dockerDisabled",
	"session_required":     "access",
	"exec_forbidden":       "dockerForbidden",
	"volumes_forbidden":    "dockerForbidden",
	"images_all_forbidden": "dockerForbidden",
	"not_found":            "expired",
	"conflict":             "dockerConflict",
	"docker_forbidden":     "dockerSocket",
	"docker_unavailable":   "dockerUnavailable",
	"docker_timeout":       "dockerTimeout",
	"docker_error":         "dockerFailed",
}

// Серверные коды превращаются в ключи локализации. Содержимое сырых ошибок
// и прочих полей каталога плагинов не отправляется в окно.
func exchange(ctx context.Context, port int, method, path string, body []byte, target any) string {
	opts := transport.Options{
		ErrorCodes:      failures,
		MapServerErrors: true,
	}
	if method != "GET" {
		opts.MIME = "application/json"
		if len(body) == 0 {
			body = []byte("{}")
		}
	}
	raw, reason := transport.Exchange(ctx, port, method, prefix+path, body, opts)
	if reason != "" {
		return reason
	}
	if json.Unmarshal(raw, target) != nil {
		return "invalid"
	}
	return ""
}

// Только включённая системная карточка задаёт разрешения. Полномочия
// вдобавок проверяет сервер при каждой операции, включая запуск оболочки.
func readSettings(ctx context.Context, port int) (settings, string) {
	var data struct {
		Plugins []struct {
			ID              string
			System, Enabled bool
			Values          json.RawMessage
		}
	}
	cfg := settings{
		AllowExec: true,
		Interval:  3,
	}
	if reason := api.Read(ctx, port, "/api/plugins", nil, &data); reason != "" {
		return cfg, reason
	}
	for _, plugin := range data.Plugins {
		if plugin.ID != "docker" || !plugin.Enabled || !plugin.System {
			continue
		}
		var values map[string]json.RawMessage
		if len(plugin.Values) > 0 && json.Unmarshal(plugin.Values, &values) != nil {
			return cfg, "invalid"
		}
		// Отсутствие настройки или неверный тип сохраняют её значение по умолчанию.
		_ = json.Unmarshal(values["allowExec"], &cfg.AllowExec)
		_ = json.Unmarshal(values["allowVolumeRemoval"], &cfg.AllowVolumeRemoval)
		_ = json.Unmarshal(values["allowImagePruneAll"], &cfg.AllowImagePruneAll)
		_ = json.Unmarshal(values["statsIntervalSeconds"], &cfg.Interval)
		return cfg, ""
	}
	return cfg, "dockerDisabled"
}

// У списка, сведений и расчёта места отдельные запросы. Закрытие вкладки
// прерывает дорогое чтение, не затрагивая уже подтверждённую операцию.
func Handle(ctx context.Context, port int, q Query) Reply {
	if !q.valid() {
		return Reply{Error: "invalid"}
	}
	if port == 0 {
		return sample.handle(q)
	}
	switch q.Kind {
	case "list":
		cfg, reason := readSettings(ctx, port)
		if reason != "" {
			return Reply{Error: reason}
		}
		var data inventory
		if reason := exchange(ctx, port, "GET", "overview", nil, &data); reason != "" {
			return Reply{Error: reason}
		}
		if !data.valid() {
			return Reply{Error: "invalid"}
		}
		return Reply{
			Inventory: &data,
			Settings:  &cfg,
		}
	case "inspect":
		var info inspection
		if reason := exchange(ctx, port, "GET", "containers/"+q.ID, nil, &info); reason != "" {
			return Reply{Error: reason}
		}
		if info.ID != q.ID || info.Networks == nil || info.Mounts == nil {
			return Reply{Error: "invalid"}
		}
		return Reply{Inspect: &info}
	case "usage":
		var data usage
		path := "usage"
		if q.Force {
			path += "?force=1"
		}
		if reason := exchange(ctx, port, "GET", path, nil, &data); reason != "" {
			return Reply{Error: reason}
		}
		if !data.valid() {
			return Reply{Error: "invalid"}
		}
		return Reply{Usage: &data}
	default:
		return change(ctx, port, q)
	}
}

// Ответ по группе или уборке содержит результат для каждой цели.
// HTTP 200 не означает успех всех действий.
func change(ctx context.Context, port int, q Query) Reply {
	var data struct {
		OK              *bool
		Action, Project string
		Results         []outcome
		Report          map[string]reclaimed
	}
	method, path := "POST", q.Target+"/"+q.ID
	var body []byte
	switch q.Kind {
	case "action":
		path += "/" + q.Action
	case "remove":
		method = "DELETE"
	case "prune":
		path = "prune"
		body, _ = json.Marshal(map[string]any{
			"targets":   q.Targets,
			"allImages": q.AllImages,
		})
	}
	if reason := exchange(ctx, port, method, path, body, &data); reason != "" {
		return Reply{Error: reason}
	}
	if data.OK == nil || q.Kind == "action" && data.Action != q.Action {
		return Reply{Error: "invalid"}
	}
	if q.Kind == "action" && q.Target == "projects" {
		if data.Project != q.ID || len(data.Results) == 0 {
			return Reply{Error: "invalid"}
		}
		return Reply{Results: data.Results}
	}
	if !*data.OK {
		return Reply{Error: "invalid"}
	}
	if q.Kind == "prune" {
		if len(data.Report) != len(q.Targets) {
			return Reply{Error: "invalid"}
		}
		for _, key := range q.Targets {
			if _, ok := data.Report[key]; !ok {
				return Reply{Error: "invalid"}
			}
		}
		return Reply{Report: data.Report}
	}
	return Reply{}
}

// Идентификатор прошёл проверку до создания канала. Имя оболочки, команда
// и адрес сервера из QML не принимаются.
func Attach(port int, id string) *terminal.Channel {
	if !objectID.MatchString(id) {
		return nil
	}
	return terminal.NewChannel(port, prefix+"exec?id="+id, "", func() terminal.Stream {
		return sample.attach(id)
	})
}
