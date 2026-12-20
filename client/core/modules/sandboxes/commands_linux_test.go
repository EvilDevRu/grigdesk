//go:build linux && !android

package sandboxes

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"grigdesk.local/tools/client/core/internal/testserver"
)

const largeTask = "9223372036854775808"

// Ответ с тем же манифестом и записью даёт такой же отпечаток.
// Сервер не участвует в хранении состояния открытого диалога.
func revision(t *testing.T, task string) string {
	t.Helper()
	var data overview
	if json.Unmarshal([]byte(sample), &data) != nil || !data.prepare() {
		t.Fatal("Проверьте тестовый снимок")
	}
	for _, entry := range data.Entries {
		if entry.Task == task {
			return entry.Revision
		}
	}
	t.Fatal(task)
	return ""
}

// Проверяем cookie, единственную запись после свежего обзора, точный путь
// и тело каждой команды, включая удаление неизвестного стенда архивным профилем.
func TestCommands(t *testing.T) {
	for _, test := range []struct {
		query Query
		path  string
		body  string
	}{
		{
			Query{
				Kind:    "up",
				Profile: "a",
			},
			"",
			`{"profile":"a","task":null}`,
		},
		{
			Query{
				Kind:    "up",
				Profile: "a",
				Task:    "902",
			},
			"",
			`{"profile":"a","task":"902"}`,
		},
		{
			Query{
				Kind:    "down",
				Profile: "a",
				Task:    "44",
			},
			"/44/down",
			`{"force":false,"profile":"a"}`,
		},
		{
			Query{
				Kind:    "down",
				Profile: "b",
				Task:    "43",
				Force:   true,
			},
			"/43/down",
			`{"force":true,"profile":"b"}`,
		},
		{
			Query{
				Kind:    "run",
				Task:    largeTask,
				Profile: "a",
				Action:  "check",
				Args: map[string]string{
					"n":     " 0 ",
					"value": " пример ",
				},
			},
			"/" + largeTask + "/actions/check",
			`{"args":{"n":"0","value":"пример"}}`,
		},
	} {
		q := test.query
		q.Confirmed = true
		if q.Kind != "up" {
			q.Revision = revision(t, q.Task)
		}
		var requests atomic.Int32
		port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
			n := requests.Add(1)
			if n == 1 && r.Method == "GET" && r.URL.RequestURI() == endpoint {
				io.WriteString(w, sample)
				return
			}
			body, _ := io.ReadAll(r.Body)
			if n != 2 || r.Method != "POST" || r.URL.RequestURI() != endpoint+test.path ||
				r.Header.Get("Origin") != "http://"+r.Host || r.Header.Get("Content-Type") != "application/json" ||
				string(body) != test.body {
				t.Error(n, r.Method, r.URL, string(body))
			}
			task := q.Task
			if task == "" {
				task = "900"
			}
			fmt.Fprintf(w, `{"task":%q,"job":{"task":%q,"profile":%q,"action":%q,"actionId":%q,
				"state":"running","startedAt":"2026-01-01T10:00:00Z","pid":77,"log":"private"}}`,
				task, task, q.Profile, q.Kind, q.Action)
		})
		reply := Handle(t.Context(), port, q)
		if requests.Load() != 2 || reply.Job == nil || reply.Job.Action != q.Kind || reply.Error != "" {
			t.Fatal(q, reply)
		}
	}
}

// Неверный адрес, неподтверждённое действие и произвольная команда
// отклоняются до первого сетевого обращения.
func TestNoDispatch(t *testing.T) {
	port := testserver.Session(t, func(http.ResponseWriter, *http.Request) {
		t.Error("Неверный запрос не должен достигнуть сервера")
	})
	for _, q := range []Query{
		{
			Kind:    "up",
			Profile: "a",
		},
		{
			Kind:      "down",
			Profile:   "a",
			Task:      "44",
			Confirmed: true,
		},
		{
			Kind:      "up",
			Profile:   "a",
			Task:      "000",
			Confirmed: true,
		},
		{
			Kind:      "up",
			Profile:   "a",
			Force:     true,
			Confirmed: true,
		},
		{
			Kind:      "up",
			Profile:   "../a",
			Confirmed: true,
		},
		{
			Kind:   "log",
			Task:   "../",
			Action: "up",
		},
		{
			Kind:      "run",
			Task:      "44",
			Action:    "../x",
			Profile:   "a",
			Revision:  revision(t, "44"),
			Confirmed: true,
		},
		{
			Kind:     "run",
			Task:     "44",
			Action:   "check",
			Profile:  "a",
			Revision: revision(t, "44"),
		},
		{Kind: "run-script"},
	} {
		if reply := Handle(t.Context(), port, q); reply.Error != "invalid" {
			t.Fatal(q, reply)
		}
	}
}

// В том числе при принудительном сносе проверяются ограничения владельца.
// Изменившиеся поля подтверждения и лишние аргументы не передаются в POST.
func TestWriteGuards(t *testing.T) {
	snapshot := sample
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		if path != endpoint {
			t.Error(path)
		}
		io.WriteString(w, snapshot)
	})
	for _, test := range []struct {
		q       Query
		failure string
	}{
		{
			Query{
				Kind:    "up",
				Task:    "44",
				Profile: "a",
			},
			"sandboxExists",
		},
		{
			Query{
				Kind:    "up",
				Profile: "b",
			},
			"sandboxUnsupported",
		},
		{
			Query{
				Kind:    "down",
				Task:    largeTask,
				Profile: "a",
				Force:   true,
			},
			"sandboxOwned",
		},
		{
			Query{
				Kind:    "down",
				Task:    "44",
				Profile: "b",
			},
			"sandboxChanged",
		},
		{
			Query{
				Kind:    "down",
				Task:    "43",
				Profile: "other",
			},
			"sandboxUnsupported",
		},
		{
			Query{
				Kind:    "run",
				Task:    largeTask,
				Profile: "a",
				Action:  "bad",
			},
			"sandboxActionError",
		},
	} {
		q := test.q
		q.Confirmed = true
		if q.Kind != "up" {
			q.Revision = revision(t, q.Task)
		}
		if result := Handle(t.Context(), port, q); result.Error != test.failure {
			t.Fatal(q, result)
		}
	}

	q := Query{
		Kind:      "run",
		Task:      largeTask,
		Profile:   "a",
		Confirmed: true,
		Action:    "check",
		Revision:  revision(t, largeTask),
	}
	for _, args := range []map[string]string{
		{},
		{"n": "01"},
		{"n": "-1"},
		{
			"n":     "0",
			"extra": "x",
		},
		{
			"n":     "1",
			"value": "a\nb",
		},
		{"n": strings.Repeat("3", 19)},
		{
			"n":     "4",
			"value": strings.Repeat("😀", 101),
		},
	} {
		q.Args = args
		if reply := Handle(t.Context(), port, q); reply.Error != "sandboxArgsError" {
			t.Fatal(args, reply)
		}
	}
	q.Args = map[string]string{"n": "10"}
	snapshot = strings.Replace(sample, "Replace?", "A changed question", 1)
	if reply := Handle(t.Context(), port, q); reply.Error != "sandboxChanged" {
		t.Fatal(reply)
	}
	snapshot = strings.Replace(sample, `"state":"done"`, `"state":"running"`, 1)
	q = Query{
		Kind:      "down",
		Task:      "44",
		Profile:   "a",
		Confirmed: true,
		Revision:  revision(t, "44"),
	}
	if reply := Handle(t.Context(), port, q); reply.Error != "sandboxBusy" {
		t.Fatal(reply)
	}
}

// Сервер мог принять команду и потерять ответ. Не повторяем запрос и не
// переносим произвольный текст ошибки в интерфейс.
func TestFailedWrite(t *testing.T) {
	for _, test := range []struct {
		status  int
		text    string
		failure string
	}{
		{409, `{"error":"slots_full","message":"private"}`, "sandboxFull"},
		{409, `{"error":"no_free_task","message":"private"}`, "sandboxNoNumbers"},
		{500, `{"error":"unexpected"}`, "sandboxUncertain"},
		{200, `{"task":"987","job":{"action":"run"}}`, "sandboxUncertain"},
	} {
		var posts atomic.Int32
		port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
			if r.Method == "GET" {
				io.WriteString(w, sample)
				return
			}
			posts.Add(1)
			w.WriteHeader(test.status)
			io.WriteString(w, test.text)
		})
		q := Query{
			Kind:      "up",
			Profile:   "a",
			Confirmed: true,
		}
		if result := Handle(t.Context(), port, q); result.Error != test.failure || posts.Load() != 1 {
			t.Fatalf("Ошибка %q, ожидалась %q. Запросов POST: %d", result.Error, test.failure, posts.Load())
		}
	}
}

// В демо нет реальной записи. Отдельный экземпляр памяти позволяет пройти
// весь цикл от назначения номера до отмены доступности стенда без ожидания.
func TestDemo(t *testing.T) {
	var demo memory
	now := time.Now()
	run := func(q Query) Reply {
		return demo.respond(t.Context(), q, now)
	}
	reply := run(Query{
		Kind:      "up",
		Profile:   "atlas",
		Confirmed: true,
	})
	if reply.Job == nil || reply.Job.State != "running" {
		t.Fatal(reply)
	}
	task := reply.Job.Task
	if run(Query{
		Kind:      "up",
		Profile:   "atlas",
		Task:      task,
		Confirmed: true,
	}).Error != "sandboxBusy" {
		t.Fatal("Повторный подъём принят")
	}
	now = now.Add(10 * time.Second)
	o := run(Query{Kind: "overview"}).Overview
	last := o.Entries[len(o.Entries)-1]
	if last.Task != task || !*last.Removable {
		t.Fatal(last)
	}
	reply = run(Query{
		Kind:      "down",
		Profile:   "atlas",
		Task:      task,
		Revision:  last.Revision,
		Confirmed: true,
	})
	if reply.Job == nil || reply.Job.Action != "down" {
		t.Fatal(reply)
	}
	now = now.Add(10 * time.Second)
	after := run(Query{Kind: "overview"}).Overview
	if len(after.Entries) != len(o.Entries)-1 || run(Query{
		Kind:   "log",
		Task:   task,
		Action: "down",
	}).Log == nil {
		t.Fatal("История сноса потеряна")
	}
}
