//go:build linux && !android

package sandboxes

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"grigdesk.local/tools/client/core/internal/testserver"
)

const sample = `{
  "profiles":[
    {"id":"a","canRaise":true,"script":"private"},
    {"id":"b","canRaise":false,"canDismantle":true}
  ],
  "sandboxes":[
    {"task":"9223372036854775808","profile":"a","owner":"pipeline","removable":false,
     "removableReason":"pipeline_owned","slot":0,"repos":[{"name":"web","path":"/tree","branch":"dev"}],
     "fePort":4301,"apiPort":8301,"serviceHost":"[::1]","standAlive":true,"feAlive":false,
     "actions":[{"id":"check","label":"Test","script":"private","description":"Demo",
       "confirm":"Replace?","args":[{"key":"n","label":"ID","type":"number","required":true},
       {"key":"value","label":"Text","type":"text","required":false}]}]},
    {"task":"43","profile":null,"owner":"manual","removable":false,
     "removableReason":"unknown_owner","apiPort":8302,"serviceHost":"user:pass@bad","repos":[]},
    {"task":"44","profile":"a","owner":"manual","removable":true,"repos":[],"updatedAt":"2026-01-01"}
  ],
  "jobs":[{"task":"44","profile":"a","action":"up","state":"done",
    "startedAt":"2026-01-01T10:00:00Z","pid":432,"log":"private","cmdline":"private"}],
  "manualRange":{"from":900,"to":999}
}`

// Проверяем старый ответ без дополнительных признаков и разные проверки портов.
// Приватные поля журнала и скриптов не должны перейти в данные QML.
func TestOverview(t *testing.T) {
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		if path != endpoint {
			t.Error(path)
		}
		io.WriteString(w, sample)
	})
	page := Handle(t.Context(), port, Query{Kind: "overview"})
	if page.Error != "" || page.Overview == nil {
		t.Fatal(page)
	}
	o := page.Overview
	site := o.Entries[0]
	if site.Task != "9223372036854775808" || site.Site != "http://[::1]:4301" ||
		*site.FeAlive || !*site.StandAlive || *site.Slot != 0 || site.Repos[0].Path != "/tree" {
		t.Fatal(site)
	}
	unknown := o.Entries[1]
	if unknown.Profile != "" || unknown.API != "http://127.0.0.1:8302" ||
		unknown.FeAlive != nil || unknown.Site != "" || !*o.Profiles[0].Dismantle {
		t.Fatal(unknown)
	}
	raw, _ := json.Marshal(page)
	if strings.Contains(string(raw), "private") || strings.Contains(string(raw), "user:pass") {
		t.Fatal("Посторонние поля в проекции")
	}
}

// Пустой и повреждённый ответы различаются. Регистр букв хоста нормализуется,
// схема, путь и учётные данные из манифеста не переносятся в ссылку.
func TestValidation(t *testing.T) {
	for _, raw := range []string{
		`{}`,
		strings.Replace(sample, `"owner":"pipeline"`, `"owner":"other"`, 1),
		strings.Replace(sample, `"task":"43"`, `"task":"043"`, 1),
		strings.Replace(sample, `"state":"done"`, `"state":"waiting"`, 1),
		strings.Replace(sample, `"key":"value"`, `"key":"n"`, 1),
		strings.Replace(sample, `"type":"text"`, `"type":"file"`, 1),
		strings.Replace(sample, `"repos":[]`, `"repos":null`, 1),
		strings.Replace(sample, `"jobs":`, `"not_jobs":`, 1),
		strings.Replace(sample, `"task":"43","profile":null`, `"task":"44","profile":"a"`, 1),
	} {
		var data overview
		if json.Unmarshal([]byte(raw), &data) == nil && data.prepare() {
			t.Fatal("Приняты неполные данные", raw)
		}
	}
	for _, host := range []string{"http://test", "x/y", "x:1", "x@a.test", "[fe80::1%net]", "[::]x"} {
		if serviceHost(host) != "127.0.0.1" {
			t.Fatal(host)
		}
	}
	if serviceHost(" TEST.Example ") != "test.example" {
		t.Fatal("Имя хоста потеряно")
	}
}

// Штатный набор задаёт возраст каждого задания. Расширенный пример должен
// открываться с запасным возрастом даже до обновления списка возрастов.
func TestDemoInitial(t *testing.T) {
	var data overview
	if err := json.Unmarshal(demo, &data); err != nil {
		t.Fatal(err)
	}
	if len(data.Jobs) != len(demoJobAges) {
		t.Fatalf("Заданий в demo.json: %d, заданных возрастов: %d", len(data.Jobs), len(demoJobAges))
	}

	data.Jobs = append(data.Jobs, job{})
	raw, err := json.Marshal(data)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	snapshot := initial(raw, now)
	if snapshot == nil || len(snapshot.Jobs) != len(data.Jobs) {
		t.Fatal("Дополнительное задание потеряно")
	}
	last := snapshot.Jobs[len(data.Jobs)-1]
	want := now.Add(-demoJobAges[len(demoJobAges)-1]).Format(time.RFC3339)
	if last.StartedAt != want {
		t.Fatalf("Время начала дополнительного задания: %q, ожидалось %q", last.StartedAt, want)
	}
}

// Графы читаются параллельно с ограничением и сохраняют порядок списка задач.
// Порядок ворот следует маршруту, а известные из списка статусы не требуют графа.
func TestPipeline(t *testing.T) {
	var mu sync.Mutex
	active, peak := 0, 0
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		if strings.HasSuffix(path, "/graph") {
			mu.Lock()
			active++
			peak = max(peak, active)
			mu.Unlock()
			defer func() {
				mu.Lock()
				active--
				mu.Unlock()
			}()
			time.Sleep(220 * time.Millisecond)
		}

		switch path {
		case "/api/tasks?sources=1":
			io.WriteString(w, `{"silenceWindow":60,"tasks":[
				{"task":9223372036854775808,"profile":"a","daemonAlive":true,
				"attempt":"a_11111111111111111111111111111111"},
				{"task":2,"profile":"other"},{"task":3,"readOnly":true},
				{"task":4,"stall":{"title":"Error"}},
				{"task":5,"daemonAlive":true,"silence":{"sec":61}},
				{"task":6,"daemonAlive":true,"manualStop":"stopped","silence":{"sec":900}},
				{"task":7,"daemonAlive":true},{"task":8},{"task":9}
			]}`)
		case "/api/tasks/9223372036854775808/graph":
			io.WriteString(w, `{"statuses":{"gate_plan":"wait","gate_accept":"premature"},
				"pos":{"x":0,"gate_accept":1,"gate_plan":2},"nodes":{"gate_accept":[0,"Accept"]}}`)
		case "/api/tasks/6/graph":
			w.WriteHeader(404)
		case "/api/tasks/7/graph", "/api/tasks/8/graph", "/api/tasks/9/graph":
			io.WriteString(w, `{"statuses":{}}`)
		default:
			t.Error(path)
		}
	})
	q := Query{Kind: "pipeline"}
	for _, id := range []string{"9", "8", "7", "6", "5", "4", "3", "2", "9223372036854775808"} {
		q.Pipeline = append(q.Pipeline, Stand{
			Task:    id,
			Profile: "a",
		})
	}
	start := time.Now()
	page := Handle(t.Context(), port, q)
	elapsed := time.Since(start)
	rows, ok := page.Rows.([]state)
	if !ok || len(rows) != 8 || rows[0].Gate != "gate_accept" || rows[0].Detail != "Accept" ||
		rows[0].Attempt != "a_11111111111111111111111111111111" {
		t.Fatal(page)
	}

	var ids, statuses []string
	for _, row := range rows {
		ids = append(ids, row.Task)
		statuses = append(statuses, row.Status)
	}
	if !slices.Equal(ids, []string{"9223372036854775808", "3", "4", "5", "6", "7", "8", "9"}) ||
		!slices.Equal(statuses, []string{
			"waiting", "inactive", "stalled", "silent", "unknown", "running", "inactive", "inactive",
		}) {
		t.Fatal(ids, statuses)
	}

	mu.Lock()
	concurrent := peak
	mu.Unlock()
	if concurrent < 2 || concurrent > 4 || elapsed >= time.Second {
		t.Fatalf("Одновременных запросов: %d, время: %s", concurrent, elapsed)
	}
}

// Чтение ограничено хвостом по номеру, а не произвольным именем файла.
// При смене типа задания возвращаем отказ без содержимого чужого журнала.
func TestLog(t *testing.T) {
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		if path != "/api/sandboxes/44/log" {
			t.Error(path)
		}
		io.WriteString(w, `{"task":"44","action":"up","state":"failed","truncated":true,
			"text":"<b>test</b>","path":"private"}`)
	})
	q := Query{
		Kind:   "log",
		Task:   "44",
		Action: "up",
	}
	reply := Handle(t.Context(), port, q)
	if reply.Log == nil || !*reply.Log.Truncated || *reply.Log.Text != "<b>test</b>" {
		t.Fatal(reply)
	}
	q.Action = "run"
	if reply := Handle(t.Context(), port, q); reply.Log != nil || reply.Error != "sandboxLogMissing" {
		t.Fatal(reply)
	}
}

// Оба события общего потока прерывают ожидание, данные остальных разделов
// не должны приводить к выдаче ложного обновления.
func TestWatch(t *testing.T) {
	for _, name := range []string{"sandbox-progress", "sandboxes-changed"} {
		port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
			if path != "/api/events" {
				t.Error(path)
			}
			w.Header().Set("Content-Type", "text/event-stream")
			fmt.Fprintf(w, "event: chat-test\ndata: {}\n\nevent: %s\ndata: {}\n\n", name)
			w.(http.Flusher).Flush()
		})
		ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
		result := Handle(ctx, port, Query{Kind: "watch"})
		cancel()
		if !result.Changed {
			t.Fatal(name, result)
		}
	}
}
