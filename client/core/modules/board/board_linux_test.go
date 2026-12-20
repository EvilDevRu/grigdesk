//go:build linux && !android

package board

import (
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"grigdesk.local/tools/client/core/internal/testserver"
)

var scope = strings.Repeat("a", 64)

func query(kind string) Query {
	return Query{Kind: kind, Driver: "atlas", Source: "atlas@" + scope, Generation: new(int64), ID: "12"}
}

// Проверяем настоящий диспетчер и транспорт на изолированном сервере.
// Тело всех записей должно иметь Origin и поколение, в том числе нулевое.
func serve(t *testing.T, run http.HandlerFunc) int {
	t.Helper()
	testserver.Prepare(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-GrigDesk-Api", "0.1")
		if testserver.AuthState(w, r) {
			return
		}
		if r.URL.RequestURI() == "/api/auth/window-session?short=1" &&
			r.Header.Get("X-GrigDesk-Window-Key") == testserver.Key {
			w.Header().Set("Set-Cookie", "grigdesk_sid=test; Path=/; HttpOnly; SameSite=Lax; Max-Age=600")
			return
		}
		if r.Header.Get("Cookie") != "grigdesk_sid=test" || r.Header.Get("X-GrigDesk-Window-Key") != "" {
			t.Error("Неверная сессия")
		}
		if r.Method != "GET" && (r.Header.Get("Origin") != "http://"+r.Host ||
			r.Header.Get("X-GrigDesk-Tracker-Generation") != "0" ||
			r.Header.Get("Content-Type") != "application/json") {
			t.Error("Нет подтверждения записи", r.Method, r.URL.Path)
		}
		run(w, r)
	}))
	t.Cleanup(server.Close)
	return server.Listener.Addr().(*net.TCPAddr).Port
}

// Полка получает записи независимо от состава задач на доске. Элементы
// второго источника переживают отказ первого, приватные снимки не выходят в Qt.
func TestShelves(t *testing.T) {
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		switch path {
		case "/api/trackers":
			io.WriteString(w, `{"drivers":[{"id":"a","name":"A","generation":0},
				{"id":"b","name":"B","generation":1}],"enabledIds":["a","b"],"default":"a"}`)
		case "/api/tracker/a/task-shelf":
			w.WriteHeader(503)
		case "/api/tracker/b/context":
			fmt.Fprintf(w, `{"generation":1,"source":"b@%s"}`, scope)
		case "/api/tracker/b/task-shelf":
			fmt.Fprintf(w, `{"scope":"%s","revision":1,"entries":[
				{"taskId":"12","title":"Title","snapshot":{"note":"private"}}]}`, scope)
		default:
			t.Error(path)
		}
	})
	page := Handle(t.Context(), port, Query{Kind: "shelfList"})
	rows, ok := page.Rows.([]shelfRow)
	if !ok || len(rows) != 1 || rows[0].Detail != "B · #12" || rows[0].Title != "Title" ||
		len(page.Unavailable) != 1 || page.Unavailable[0] != "A" {
		t.Fatal(page)
	}
	body, _ := json.Marshal(page)
	if strings.Contains(string(body), "private") {
		t.Fatal("Посторонние поля на полке")
	}
}

// Основная доска и порядок берутся из включённых подключений. В каталоге
// остаются пропавшие пакеты, внешние адреса картинок до окна не доходят.
func TestCatalog(t *testing.T) {
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		if path != "/api/trackers" {
			t.Error(path)
		}
		io.WriteString(w, `{
			"drivers":[{"id":"atlas","name":"Atlas","generation":0,"logoUrl":"https://example.test/"},
				{"id":"extra","name":"Hidden","generation":5}],
			"enabledIds":["missing","atlas"],"activeIds":["extra"],"default":"atlas"
		}`)
	})
	page := Handle(t.Context(), port, Query{Kind: "catalog"})
	rows, ok := page.Rows.([]Driver)
	if !ok || page.Default != "atlas" || len(rows) != 2 || rows[0].ID != "missing" ||
		rows[0].Generation != nil || rows[1].Name != "Atlas" || rows[1].Logo != "" {
		t.Fatal(page)
	}
}

// Пустой список, повреждённый ответ и смена контекста различаются.
// Не обращаемся к основной доске при любой ошибке адресной ветки.
func TestBoard(t *testing.T) {
	for _, test := range []struct{ body, want string }{
		{`"tasks":[]`, ""},
		{`"tasks":[{"id":1,"title":" "}]`, "invalid"},
		{`"tasks":null`, "invalid"},
		{`"tasks":[{"id":"1","title":2}]`, "invalid"},
		{`"tasks":[{"id":"1","title":"A","source":"other"}]`, "invalid"},
		{`"sandboxes":[]`, "invalid"},
		{`"tasks":[],"generation":1`, "expired"},
	} {
		port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
			if path != "/api/tracker/atlas/dashboard" {
				t.Error(path)
			}
			io.WriteString(w, `{"trackerId":"atlas","generation":0,`+test.body+`}`)
		})
		page := Handle(t.Context(), port, query("list"))
		if page.Error != test.want || page.Personal != nil || page.Capabilities != nil {
			t.Fatal(test.body, page)
		}
		if rows, ok := page.Rows.([]Task); test.want == "" && (!ok || len(rows) != 0 || rows == nil) {
			t.Fatal("Пустой ответ потерян")
		}
	}
}

// Одна задача может попасть в несколько ролей. В исходный список
// просмотренных включается только собственная работа этого владельца.
func TestRolesAndPersonal(t *testing.T) {
	var baseline atomic.Int32
	port := serve(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/tracker/atlas/dashboard":
			if r.Header.Get("X-GrigDesk-Tracker-Refresh") != "background" {
				t.Error("Нет признака фонового чтения")
			}
			fmt.Fprintf(w, `{
				"trackerId":"atlas","generation":0,"source":"atlas@%s","capabilities":{"create":true},
				"tasks":[{"id":12,"title":"Mine","key":"WEB-5","statusText":"To Do","statusLabel":"Old",
					"statusKind":"todo","timerStartedAt":"23.4","description":"private"}],
				"created":[{"id":"12","title":"Mine"},{"id":13,"title":"Self","responsibleId":4,"createdBy":4},
					{"id":14,"title":"None","responsibleId":null},{"id":"12345678901234567890","title":"Sent"}],
				"toReview":[{"id":"12","title":"Mine"}],
				"accomplice":[{"id":15,"title":"Other"}],"auditor":[{"id":15,"title":"Other"}]
			}`, scope)
		case "/api/tracker/atlas/context":
			fmt.Fprintf(w, `{"generation":0,"source":"atlas@%s"}`, scope)
		case "/api/tracker/atlas/task-favorites":
			fmt.Fprintf(w, `{"scope":"%s","revision":5,"taskIds":["12"]}`, scope)
		case "/api/tracker/atlas/task-shelf":
			io.WriteString(w, `{"scope":"foreign","revision":5,"entries":[]}`)
		case "/api/tracker/atlas/task-seen":
			if r.Method == "POST" {
				baseline.Add(1)
				data, _ := io.ReadAll(r.Body)
				if string(data) != `{"baseline":true,"taskIds":["12"]}` {
					t.Error(string(data))
				}
			}
			fmt.Fprintf(w, `{"scope":"%s","revision":2,"initialized":%t,"taskIds":["12"]}`, scope, r.Method == "POST")
		default:
			t.Error(r.URL.Path)
		}
	})
	q := query("list")
	q.Background = true
	page := Handle(t.Context(), port, q)
	rows, ok := page.Rows.([]Task)
	if !ok || len(rows) != 3 || !page.Capabilities.Create || rows[0].Key != "WEB-5" || rows[0].Started != 23 ||
		rows[0].Status != "To Do" || rows[0].Description != "" ||
		strings.Join(rows[0].Roles, ",") != "mine,review" ||
		rows[1].ID != "12345678901234567890" || strings.Join(rows[2].Roles, ",") != "participant,observer" {
		t.Fatal(page)
	}
	p := page.Personal
	if p.Shelf != nil || !p.Favorites.IDs["12"] || !p.Seen.IDs["12"] || baseline.Load() != 1 {
		t.Fatal(p)
	}
}

// Смена владельца и поколения останавливает запрос до записи.
// Некорректный адрес или команда не должны породить даже чтение контекста.
func TestRejectStaleAndUnknown(t *testing.T) {
	var attempts atomic.Int32
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		if path != "/api/tracker/atlas/context" {
			t.Error("Непредусмотренный маршрут", path)
		}
		attempts.Add(1)
		fmt.Fprintf(w, `{"generation":0,"source":"atlas@%s","capabilities":{}}`, scope)
	})
	for _, kind := range []string{"detail", "favorite", "create", "check", "analyze", "complete"} {
		q := query(kind)
		q.Source = "atlas@" + strings.Repeat("b", 64)
		q.Title, q.Item = "Test", "2"
		if p := Handle(t.Context(), port, q); p.Error != "expired" {
			t.Fatal(kind, p)
		}
	}
	if p := Handle(t.Context(), port, query("start")); p.Error != "boardUnsupported" {
		t.Fatal(p)
	}
	q := query("comment")
	q.Text = "empty"
	*q.Generation = 4
	if p := Handle(t.Context(), port, q); p.Error != "expired" {
		t.Fatal(p)
	}
	for _, kind := range []string{"check", "comment", "create", "delete", "../start"} {
		if p := Handle(t.Context(), port, query(kind)); p.Error != "invalid" {
			t.Fatal(kind, p)
		}
	}
	for _, driver := range []string{"../tracker", "own", "/", "A", "a//b", "a--b"} {
		bad := query("list")
		bad.Driver = driver
		if p := Handle(t.Context(), port, bad); p.Error != "invalid" {
			t.Fatal(driver, p)
		}
	}
	if attempts.Load() != 8 {
		t.Fatal(attempts.Load())
	}
}

// Карточка, комментарии, список проектов и оценка читаются отдельно.
// Проверяем разные формы ответа, очистку разметки и циклы в чек-листе.
func TestDetail(t *testing.T) {
	port := serve(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/tracker/atlas/context" {
			fmt.Fprintf(w, `{"generation":0,"source":"atlas@%s",
				"capabilities":{"comments":true,"create":true,"projects":true}}`, scope)
			return
		}
		if r.Header.Get("X-GrigDesk-Tracker-Generation") != "0" {
			t.Error("Потеряно поколение")
		}
		switch r.URL.Path {
		case "/api/tracker/atlas/task/12":
			io.WriteString(w, `{"id":"12","title":"Card","source":"b24","status_label":"Running",
				"description":"<p>First</p><script>hidden</script><p>A &amp; B</p>","timerKnown":false,
				"responsible":{"id":"a","name":"John","icon":"hidden"},"group_id":4,"group_name":"Shop",
				"checklist":{"00":{"title":"List"},"2":{"title":"Second","parentId":"00","sortIndex":"2"},
					"1":{"title":"First","isComplete":"Y","parentId":"00","sortIndex":1},
					"3":{"title":"Cycle","parentId":4},"4":{"title":"Loop","parentId":3}}}`)
		case "/api/tracker/atlas/task/12/comments":
			io.WriteString(w, `{"comments":[{"text":"<i>Answer</i>","author":"John"}]}`)
		case "/api/tracker/atlas/groups":
			io.WriteString(w, `{"groups":[{"id":1,"name":"Site"}]}`)
		case "/api/analysis/12":
			if r.URL.Query().Get("source") != "atlas@"+scope {
				t.Error("Потерян источник")
			}
			fmt.Fprintf(w, `{"task":12,"source":"atlas@%s","analysis":{"summary":"Estimate",
				"complexity":3,"questions":[{"text":"Ready?"}]},"note":"hidden","stale":["hidden"]}`, scope)
		default:
			t.Error(r.URL.Path)
		}
	})
	page := Handle(t.Context(), port, query("detail"))
	item := page.Task
	if item == nil || item.Status != "Running" || item.Description != "First\nA & B" || item.TimerKnown ||
		item.Responsible != "John" || item.Project != "Shop" || len(item.Checks) != 5 {
		t.Fatal(page, item)
	}
	var checked bool
	for _, c := range item.Checks {
		if c.ID == "1" && c.Depth == 1 && c.Complete {
			checked = true
		}
	}
	if !checked {
		t.Fatal(item.Checks)
	}
	for kind, want := range map[string]string{"comments": "Answer", "groups": "Site", "analysis": "Ready?"} {
		data, _ := json.Marshal(Handle(t.Context(), port, query(kind)))
		if !strings.Contains(string(data), want) || strings.Contains(string(data), "hidden") {
			t.Fatal(string(data))
		}
	}
}
