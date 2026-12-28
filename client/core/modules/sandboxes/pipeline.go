package sandboxes

import (
	"bytes"
	"context"
	"encoding/json"
	"strings"
	"sync"

	"grigdesk.local/tools/client/core/catalog"
	"grigdesk.local/tools/client/core/internal/directory"
	"grigdesk.local/tools/client/core/platform/transport"
)

type pipelineTask struct {
	Task        any
	Title       string
	Profile     string
	Attempt     string
	DaemonAlive bool
	ReadOnly    bool
	ManualStop  string
	Stall       *struct {
		Title string
		Hint  string
	}
	Silence *struct {
		Sec float64
	}
}

type state struct {
	Stand
	Attempt string `json:"attempt,omitempty"`
	Title   string `json:"title"`
	Status  string `json:"status"`
	Gate    string `json:"gate,omitempty"`
	Detail  string `json:"detail,omitempty"`
}

// Go не сохраняет порядок ключей в map. Для двух одновременно ожидающих ворот
// нужен первый узел маршрута, как в shared/pipeline/pipelineWait.ts.
func nodeOrder(raw []byte) []string {
	source := json.NewDecoder(bytes.NewReader(raw))
	if start, err := source.Token(); err != nil || start != json.Delim('{') {
		return nil
	}
	names := []string{}
	for source.More() {
		name, err := source.Token()
		var value json.RawMessage
		if err != nil || source.Decode(&value) != nil {
			return nil
		}
		names = append(names, name.(string))
	}
	return names
}

// Отсутствие графа оставляет состояние неизвестным. Ответ без ожидающих
// ворот позволяет отличить неактивную задачу от неполного снимка.
func gate(ctx context.Context, port int, id string) (string, string, bool) {
	raw, failure := transport.Get(ctx, port, "/api/tasks/"+id+"/graph")
	var graph struct {
		Pos      json.RawMessage
		Statuses json.RawMessage
		Nodes    map[string][]any
	}
	var statuses map[string]string
	if failure != "" || json.Unmarshal(raw, &graph) != nil ||
		json.Unmarshal(graph.Statuses, &statuses) != nil || statuses == nil {
		return "", "", false
	}
	order := nodeOrder(graph.Pos)
	if order == nil {
		order = nodeOrder(graph.Statuses)
	}
	for _, name := range order {
		status := statuses[name]
		if !strings.HasPrefix(name, "gate_") || (status != "wait" && status != "premature") {
			continue
		}
		label := ""
		if node := graph.Nodes[name]; len(node) > 1 {
			label, _ = node[1].(string)
		}
		return name, label, true
	}
	return "", "", true
}

// Приоритет соответствует сводке конвейера. Архив, сбой и молчание уже
// определяются списком задач, дополнительное чтение графа им не нужно.
func (t pipelineTask) describe(ctx context.Context, port int, id string, window float64) state {
	row := state{
		Stand: Stand{
			Task:    id,
			Profile: t.Profile,
		},
		Title:   t.Title,
		Attempt: t.Attempt,
		Status:  "unknown",
	}
	switch {
	case t.ReadOnly:
		row.Status = "inactive"
	case t.Stall != nil:
		row.Status = "stalled"
		row.Detail = strings.TrimSpace(t.Stall.Title + " " + t.Stall.Hint)
	case t.DaemonAlive && t.ManualStop == "" && window > 0 && t.Silence != nil && t.Silence.Sec >= window:
		row.Status = "silent"
	default:
		name, label, known := gate(ctx, port, id)
		switch {
		case !known:
			return row
		case name != "":
			row.Status = "waiting"
			row.Gate = name
			row.Detail = label
		case t.DaemonAlive:
			row.Status = "running"
		default:
			row.Status = "inactive"
		}
	}
	return row
}

// Запрашиваем графы только для стендов конвейера с совпавшим профилем.
// До четырёх чтений идут параллельно, а их результаты занимают места из списка задач.
func tasks(ctx context.Context, port int, selected []Stand) Reply {
	wanted := map[string]string{}
	for _, stand := range selected {
		if !stand.valid() {
			return Reply{Error: "invalid"}
		}
		wanted[stand.Task] = stand.Profile
	}
	if port == 0 {
		rows := []state{}
		for i, t := range catalog.Sample().Tasks {
			if profile, exists := wanted[t.ID]; exists && (profile == "" || profile == t.Profile) {
				rows = append(rows, state{
					Stand: Stand{
						Task:    t.ID,
						Profile: t.Profile,
					},
					Title:   t.Title,
					Attempt: catalog.SampleAttempt(i),
					Status:  "waiting",
					Gate:    "gate_accept",
				})
			}
		}
		return Reply{Rows: rows}
	}

	raw, failure := transport.Get(ctx, port, "/api/tasks?sources=1")
	if failure != "" {
		return Reply{Error: failure}
	}
	var list struct {
		Tasks         []pipelineTask
		SilenceWindow float64
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	if !json.Valid(raw) || decoder.Decode(&list) != nil || list.Tasks == nil {
		return Reply{Error: "invalid"}
	}

	rows := make([]state, min(len(wanted), len(list.Tasks)))
	slots := make(chan struct{}, 4)
	var wait sync.WaitGroup
	count := 0
read:
	for _, task := range list.Tasks {
		if ctx.Err() != nil {
			break
		}
		id, valid := directory.TaskString(task.Task)
		match, exists := wanted[id]
		if !valid || !exists || (match != "" && task.Profile != "" && task.Profile != match) {
			continue
		}
		select {
		case slots <- struct{}{}:
		case <-ctx.Done():
			break read
		}

		delete(wanted, id)
		row := &rows[count]
		count++
		wait.Go(func() {
			defer func() {
				<-slots
			}()
			*row = task.describe(ctx, port, id, list.SilenceWindow)
		})
	}
	wait.Wait()
	return Reply{Rows: rows[:count]}
}
