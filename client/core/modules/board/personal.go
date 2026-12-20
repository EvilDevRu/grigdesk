package board

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"sync"
	"time"

	"grigdesk.local/tools/client/core/platform/transport"
)

// Пустые отметки и недоступное хранилище различаются. Ревизия позволяет
// окну отвергнуть чтение, закончившееся после более свежей записи.
type Marks struct {
	Revision int64           `json:"revision"`
	IDs      map[string]bool `json:"ids"`
}

type Personal struct {
	Favorites *Marks `json:"favorites,omitempty"`
	Seen      *Marks `json:"seen,omitempty"`
	Shelf     *Marks `json:"shelf,omitempty"`
}

type personalData struct {
	Scope       string
	Revision    *int64
	TaskIDs     []string
	Initialized *bool
	Entries     []struct{ TaskID, Title string }
}

func (data personalData) owned(q Query) bool {
	_, scope, _ := strings.Cut(q.Source, "@")
	return data.Scope == scope && data.Revision != nil && *data.Revision >= 0
}

// Список номеров из истории или избранного не заменяет записи полки.
// Для неё даже пустой ответ должен содержать отдельный массив entries.
func (data personalData) marks(q Query, kind string) *Marks {
	if !data.owned(q) {
		return nil
	}
	ids := data.TaskIDs
	if kind == "shelf" {
		if data.Entries == nil {
			return nil
		}
		ids = make([]string, 0, len(data.Entries))
		for _, entry := range data.Entries {
			ids = append(ids, entry.TaskID)
		}
	}
	if ids == nil || kind == "seen" && (data.Initialized == nil || !*data.Initialized) {
		return nil
	}
	marks := &Marks{Revision: *data.Revision, IDs: make(map[string]bool, len(ids))}
	for _, id := range ids {
		if !numberPattern.MatchString(id) {
			return nil
		}
		marks.IDs[id] = true
	}
	return marks
}

// Хранилища независимы. Не выдаём все задачи за новые при недоступности
// истории и не блокируем список из-за отказа полки или избранного.
func readPersonal(ctx context.Context, port int, q Query, rows []Task) *Personal {
	bounded, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	var result Personal
	var wait sync.WaitGroup
	for kind, target := range map[string]**Marks{
		"favorites": &result.Favorites, "seen": &result.Seen, "shelf": &result.Shelf,
	} {
		wait.Go(func() {
			var data personalData
			path := q.prefix() + "/task-" + kind
			opts := transport.Options{Generation: q.Generation}
			if readJSON(bounded, port, path, opts, &data) != "" {
				return
			}
			if kind == "seen" && data.Initialized != nil && !*data.Initialized {
				*target = baseline(bounded, port, q, rows, data)
				return
			}
			*target = data.marks(q, kind)
		})
	}
	wait.Wait()
	return &result
}

// При первой загрузке личного списка объявляем старые задачи просмотренными,
// как и в веб-клиенте. Никогда не инициализируем историю после ошибки чтения.
func baseline(ctx context.Context, port int, q Query, rows []Task, data personalData) *Marks {
	if !data.owned(q) || data.TaskIDs == nil {
		return nil
	}
	if _, failure := confirm(ctx, port, q); failure != "" {
		return nil
	}
	ids := make([]string, 0, len(rows))
	for _, row := range rows {
		if slices.Contains(row.Roles, "mine") {
			ids = append(ids, row.ID)
		}
	}
	for {
		n := min(1000, len(ids))
		last := n == len(ids)
		payload := map[string]any{"taskIds": ids[:n], "baseline": last}
		var reply personalData
		failure := send(ctx, port, q, "POST", q.prefix()+"/task-seen", payload, &reply)
		if failure != "" || !reply.owned(q) || reply.TaskIDs == nil {
			return nil
		}
		if last {
			return reply.marks(q, "seen")
		}
		ids = ids[n:]
	}
}

// Тело взято из белого списка команд. Удаление также идёт с Origin и
// корректным JSON, чтобы сервер проверял его по общим правилам записи.
func send(ctx context.Context, port int, q Query, method, path string, payload, dst any) string {
	body, err := json.Marshal(payload)
	if err != nil {
		return "invalid"
	}
	opts := transport.Options{MIME: "application/json", Generation: q.Generation}
	response, failure := transport.Exchange(ctx, port, method, path, body, opts)
	if failure != "" {
		return failure
	}
	if json.Unmarshal(response, dst) != nil {
		return "invalid"
	}
	return ""
}
