// Package routes читает схему опубликованного каталога или черновика.
// Решения о публикации и запуске требуют двух разных снимков и действий человека.
package routes

import (
	"context"
	"encoding/json"
	"regexp"
	"time"

	"grigdesk.local/tools/client/core/platform/events"
	"grigdesk.local/tools/client/core/platform/transport"
)

var (
	profileID  = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,63}$`)
	entityID   = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,40}$`)
	digest     = regexp.MustCompile(`^[a-f0-9]{64}$`)
	uuid       = regexp.MustCompile(`^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$`)
	taskNumber = regexp.MustCompile(`^[1-9][0-9]{0,18}$`)
)

type Query struct {
	Kind      string
	Profile   string
	Route     string
	Catalog   string
	Draft     string
	Review    *Review
	Operation string
	Task      *Task
	Launch    *Launch
}

type Reply struct {
	Error       string       `json:"error,omitempty"`
	Message     string       `json:"message,omitempty"`
	Book        *Book        `json:"book,omitempty"`
	Options     *Options     `json:"options,omitempty"`
	Environment *Environment `json:"environment,omitempty"`
	Operation   string       `json:"operation,omitempty"`
	Result      string       `json:"result,omitempty"`
	Attempt     string       `json:"attempt,omitempty"`
	Warnings    []string     `json:"warnings,omitempty"`
	Event       string       `json:"event,omitempty"`
}

type TaskCheck func(context.Context, int, Task) string
type DemoStart func(Task, string, Route) string

type client struct {
	ctx   context.Context
	port  int
	check TaskCheck
	start DemoStart
	Query
}

// Timeout учитывает подготовку попытки и повторную проверку каталога движком.
// Ожидание серверных событий завершается собственным коротким таймером.
func Timeout(q Query) time.Duration {
	switch q.Kind {
	case "launch", "publish":
		return 2 * time.Minute
	case "watch":
		return 35 * time.Second
	default:
		return 45 * time.Second
	}
}

// New связывает запуск с повторным чтением исходной карточки доски.
// Нулевой порт изначально обозначает автономный пример и не служит запасным источником.
func New(check TaskCheck, start DemoStart) func(context.Context, int, Query) Reply {
	return func(ctx context.Context, port int, q Query) Reply {
		if q.Kind != "options" || q.Profile != "" {
			if !profileID.MatchString(q.Profile) {
				return Reply{Error: "invalid"}
			}
		}
		if q.Route != "" && !entityID.MatchString(q.Route) ||
			q.Catalog != "" && !digest.MatchString(q.Catalog) ||
			q.Draft != "" && (!uuid.MatchString(q.Draft) || q.Catalog != "") ||
			q.Task != nil && !q.Task.valid() {
			return Reply{Error: "invalid"}
		}

		c := client{ctx: ctx, port: port, check: check, start: start, Query: q}
		if port == 0 {
			return c.example()
		}

		switch q.Kind {
		case "list":
			return c.list()
		case "options":
			return c.options()
		case "launch":
			return c.launch()
		case "publish":
			return c.publish()
		case "receipt":
			return c.receipt()
		case "watch":
			return c.watch()
		}
		return Reply{Error: "invalid"}
	}
}

func (c client) base() string {
	return "/api/routes/" + c.Profile
}

// Отделяем явный отказ сервера от неопределённого результата записи.
// В частности, отсутствие квитанции не разрешает повторить POST.
func (c client) request(path string, payload any, result any) Reply {
	method := "GET"
	var data []byte
	var problem transport.Problem
	opts := transport.Options{Problem: &problem}
	if payload != nil {
		method = "POST"
		opts.MIME = "application/json"
		data, _ = json.Marshal(payload)
	}

	raw, failure := transport.Exchange(c.ctx, c.port, method, path, data, opts)
	if failure == "" && (string(raw) == "null" || json.Unmarshal(raw, result) != nil) {
		failure = "invalid"
	}
	switch problem.Error {
	case "state_changed", "catalog_changed", "routes_draft_conflict", "routes_source_conflict",
		"routes_catalog_conflict", "route_not_published":
		return Reply{Error: "routeChanged"}
	case "session_required":
		return Reply{Error: "routeSessionRequired"}
	case "routes_operation_not_found":
		return Reply{Error: "routeNoOperation"}
	case "task_source_mismatch":
		return Reply{Error: "routeTaskChanged"}
	case "run_exists":
		return Reply{Error: "routeOnPipeline"}
	}
	if problem.StatusCode == 404 && (problem.Error == "" || problem.Error == "Not Found") {
		return Reply{Error: "routeOldServer"}
	}
	if problem.StatusCode >= 400 && problem.StatusCode < 500 && problem.Message != "" {
		return Reply{Error: failure, Message: problem.Message}
	}
	return Reply{Error: failure}
}

// Обрабатываем только сигнал о смене активного проекта. Сам документ
// всегда перечитываем через авторизованный API, не из данных события.
func (c client) watch() Reply {
	ctx, cancel := context.WithTimeout(c.ctx, 30*time.Second)
	defer cancel()
	stream := events.Shared.Subscribe(ctx, c.port, "routes-")
	for {
		select {
		case <-ctx.Done():
			return Reply{Event: "refresh"}
		case event, ok := <-stream:
			if !ok {
				return Reply{Error: "offline"}
			}
			var owner struct{ Profile string }
			if json.Unmarshal(event.Data, &owner) == nil && owner.Profile == c.Profile {
				return Reply{Event: event.Name}
			}
		}
	}
}
