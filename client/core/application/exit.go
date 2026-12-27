package application

import (
	"context"
	"encoding/json"
	"sync"
	"time"

	"grigdesk.local/tools/client/core/modules/pipeline"
	"grigdesk.local/tools/client/core/platform/connection"
	"grigdesk.local/tools/client/core/platform/transport"
)

type exitQuery struct {
	Kind string
}

type exitItem struct {
	Kind   string `json:"kind"`
	Title  string `json:"title"`
	Detail string `json:"detail"`
	key    string
	task   pipeline.Query
}

type exitReply struct {
	Phase string     `json:"phase"`
	Rows  []exitItem `json:"rows,omitempty"`
	Error string     `json:"error,omitempty"`
}

// В Qt один владелец сервера на весь процесс. От окна принимаем только
// действие, а порт, попытки и состав подтверждённого списка остаются в Go.
type exitSession struct {
	sync.Mutex
	child *connection.Child
	rows  []exitItem
	ready bool
}

// Серверу даём больше его штатных 30 секунд, чтобы дождаться выхода ОС.
// Проверка состояния и предварительная остановка ограничены отдельно.
func exitTimeout(q exitQuery) time.Duration {
	if q.Kind == "drain" {
		return 40 * time.Second
	}
	if q.Kind == "stop" {
		return 20 * time.Second
	}
	return 8 * time.Second
}

// Обновляем состав перед Stop и перед разрывом канала. Новая работа или
// смена поколения требуют отдельного согласия, исчезнувшая работа не мешает.
func (s *exitSession) handle(ctx context.Context, _ int, q exitQuery) exitReply {
	s.Lock()
	defer s.Unlock()

	child := connection.Owned()
	if child == nil {
		return exitReply{Phase: "done"}
	}
	if q.Kind == "inspect" || child != s.child {
		s.child = child
		s.rows = nil
		s.ready = false
		q.Kind = "inspect"
	}

	if q.Kind == "drain" && s.ready {
		s.ready = false
		if reason := child.Drain(ctx); reason != "" {
			return exitReply{Error: reason}
		}
		return exitReply{Phase: "done"}
	}
	if q.Kind != "inspect" && q.Kind != "stop" {
		return exitReply{Error: "invalid"}
	}

	rows, failure := exitWork(ctx, child.Port())
	if failure != "" || connection.Owned() != child {
		return exitReply{Error: "exitInspectFailed"}
	}
	if len(rows) > 0 && (q.Kind == "inspect" || addedWork(s.rows, rows)) {
		s.rows = rows
		return exitReply{Phase: "confirm", Rows: rows}
	}
	s.rows = nil

	if hasPipeline(rows) {
		owned := func() bool {
			return connection.Owned() == child
		}
		if !stopPipelines(ctx, child.Port(), rows, owned) {
			return exitReply{Error: "exitStopFailed", Rows: rows}
		}
		fresh, failure := exitWork(ctx, child.Port())
		if failure != "" || connection.Owned() != child {
			return exitReply{Error: "exitInspectFailed"}
		}
		if hasPipeline(fresh) || addedWork(rows, fresh) {
			s.rows = fresh
			return exitReply{Phase: "confirm", Rows: fresh}
		}
		rows = fresh
	}
	s.ready = true
	return exitReply{Phase: "drain", Rows: rows}
}

// Номер чата не идентифицирует ход. Новый запуск под тем же названием
// нельзя считать частью ранее подтверждённой остановки.
func addedWork(old, fresh []exitItem) bool {
	seen := make(map[string]bool)
	for _, item := range old {
		seen[item.key] = true
	}
	for _, item := range fresh {
		if !seen[item.key] {
			return true
		}
	}
	return false
}

// Новая попытка требует подтверждения даже при совпадении номера задачи.
// При повторной проверке любой живой конвейер задерживает разрыв канала.
func hasPipeline(rows []exitItem) bool {
	for _, row := range rows {
		if row.Kind == "pipeline" {
			return true
		}
	}
	return false
}

type exitRun struct {
	ChatKey  string
	RunID    string
	TurnID   string
	Source   string
	Snapshot struct{ ProviderID string }
}

// Из активных запусков берём только идентичность и исполнителя. Записи
// очереди показываем отдельно даже для чата с уже идущим ходом.
func exitWork(ctx context.Context, port int) ([]exitItem, string) {
	data, failure := transport.Get(ctx, port, "/api/chat/active")
	var activity struct {
		Active []exitRun
		Queued []exitRun
	}
	if failure != "" || json.Unmarshal(data, &activity) != nil ||
		activity.Active == nil || activity.Queued == nil {
		return nil, "invalid"
	}

	known := make(map[string]string)
	for _, run := range activity.Active {
		known[run.ChatKey] = ""
	}
	for _, run := range activity.Queued {
		known[run.ChatKey] = ""
	}
	titles := exitTitles(ctx, port, known)
	var rows []exitItem
	for _, run := range activity.Active {
		kind := "chat"
		if run.Source == "background" {
			kind = "background"
		}
		rows = append(rows, exitItem{
			Kind:   kind,
			Title:  titles[run.ChatKey],
			Detail: run.Snapshot.ProviderID,
			key:    kind + ":" + run.ChatKey + ":" + run.RunID,
		})
	}
	for _, run := range activity.Queued {
		rows = append(rows, exitItem{
			Kind:  "queued",
			Title: titles[run.ChatKey],
			key:   "queued:" + run.ChatKey + ":" + run.TurnID,
		})
	}
	tasks, failure := exitTasks(ctx, port)
	return append(rows, tasks...), failure
}

// Название необязательно. Запрашиваем только шапки занятых чатов, без
// выгрузки общей истории и без передачи служебных ключей в окно.
func exitTitles(ctx context.Context, port int, known map[string]string) map[string]string {
	if len(known) == 0 || len(known) > 100 {
		return nil
	}
	body, _ := json.Marshal(map[string]any{"known": known, "onlyKnown": true})
	raw, failure := transport.Request(ctx, port, "POST", "/api/chat/store/changes", body, "application/json")
	var data struct {
		Sessions []struct{ ID, Title string }
	}
	if failure != "" || json.Unmarshal(raw, &data) != nil {
		return nil
	}
	for _, head := range data.Sessions {
		known[head.ID] = head.Title
	}
	return known
}

// Список конвейеров и допуск действия получаем тем же путём, что и экран
// попытки. Ворота без процесса и архивные графы не останавливаем.
func exitTasks(ctx context.Context, port int) ([]exitItem, string) {
	page := pipeline.Handle(ctx, port, pipeline.Query{Kind: "list"})
	if page.Error != "" {
		return nil, page.Error
	}
	var rows []exitItem
	for _, item := range page.Rows {
		if item.Live && !item.ReadOnly {
			rows = append(rows, exitItem{
				Kind:   "pipeline",
				Title:  item.Title,
				Detail: "#" + item.ID,
				key:    "task:" + item.ID + ":" + item.Profile + ":" + item.Attempt,
				task: pipeline.Query{
					Kind:    "card",
					Task:    item.ID,
					Profile: item.Profile,
					Attempt: item.Attempt,
				},
			})
		}
	}
	return rows, ""
}

// Сверяем попытку и ревизию штатной командой Stop. Получение stop_sent
// ещё не подтверждает остановку, поэтому ждём снятия daemonAlive.
func stopPipelines(ctx context.Context, port int, rows []exitItem, owned func() bool) bool {
	waiting := make(map[string]bool)
	for _, row := range rows {
		if row.Kind != "pipeline" {
			continue
		}
		query := row.task
		page := pipeline.Handle(ctx, port, query)
		if page.Card == nil || page.Card.Command != "stop" || !owned() {
			return false
		}
		query.Kind = "stop"
		query.Revision = page.Card.Revision
		if result := pipeline.Handle(ctx, port, query); result.Error != "" {
			return false
		}
		waiting[row.key] = true
	}
	for {
		current, failure := exitTasks(ctx, port)
		if failure != "" {
			return false
		}
		live := false
		for _, task := range current {
			live = live || waiting[task.key]
		}
		if !live {
			return true
		}
		select {
		case <-ctx.Done():
			return false
		case <-time.After(500 * time.Millisecond):
		}
	}
}
