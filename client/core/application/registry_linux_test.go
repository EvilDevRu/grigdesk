//go:build linux && !android

package application

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"grigdesk.local/tools/client/core/internal/testserver"
)

// Смена страницы отменяет и ещё не начавшееся чтение, и активную
// подписку. Проверяем закрытие HTTP без ожидания тридцатисекундного срока.
func TestCancelBoardWatch(t *testing.T) {
	request := []byte(`{"module":"board","kind":"watch"}`)
	id := Begin()
	Cancel(id)
	if got := Read(id, 1, request); string(got) != `{"error":"expired"}` {
		t.Fatal(string(got))
	}

	started := make(chan struct{})
	closed := make(chan struct{})
	done := make(chan struct{})
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		if path != "/api/events" {
			t.Error(path)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		w.(http.Flusher).Flush()
		close(started)
		defer close(closed)
		for {
			if _, err := io.WriteString(w, ": ping\n\n"); err != nil {
				return
			}
			if http.NewResponseController(w).Flush() != nil {
				return
			}
			time.Sleep(5 * time.Millisecond)
		}
	})

	id = Begin()
	defer Cancel(id)
	go func() {
		defer close(done)
		Read(id, port, request)
	}()
	select {
	case <-started:
	case <-time.After(2 * time.Second):
		t.Fatal("Поток не открыт")
	}
	Cancel(id)
	for _, ch := range []chan struct{}{done, closed} {
		select {
		case <-ch:
		case <-time.After(2 * time.Second):
			t.Fatal("Поток не освобождён")
		}
	}
}

// В тесте работает только временный HTTP-сервер. Проверяем, что открытие
// навигации не читает содержимое панелей, а выбор посылает только разрешённые GET.
func TestPanelReads(t *testing.T) {
	hash := strings.Repeat("a", 64)
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		switch path {
		case "/api/plugins":
			io.WriteString(w, `{"plugins":[{"id":"docker","enabled":true,"system":true}]}`)
		case "/api/tracker/atlas/dashboard":
			io.WriteString(w, `{"trackerId":"atlas","generation":0,"tasks":[{"id":"12","title":"A","status":2}]}`)
		case "/api/inbox":
			fmt.Fprintf(w, `{"channels":[],"items":[{"ref":"one","revision":"v1_%s",
				"source":{"title":"C"},"messages":[{"messageRef":"m","text":"private"}]}]}`,
				strings.Repeat("x", 43))
		case "/api/db/engines":
			io.WriteString(w, `{"engines":[{"id":"mysql","label":"MySQL"}]}`)
		case "/api/db/profiles":
			io.WriteString(w, `{"profiles":[{"label":"D","password":"private","engine":"mysql"}]}`)
		case "/api/docker/overview":
			io.WriteString(w, `{"containers":[{"id":"abc123abc123","name":"F","image":"image",
                "state":"running","command":"private"}],"images":[],"volumes":[],"networks":[]}`)
		case "/api/sandboxes":
			io.WriteString(w, `{"sandboxes":[{"task":"12","profile":"project","repos":["private"]}]}`)
		case "/api/routes/project/editor/map":
			fmt.Fprintf(w, `{"profile":"project","currentCatalogHash":%q,"source":{"mode":"editor"},
                "rows":[{"id":"review","title":"Review","nodes":[],"edges":[],"transitions":[]}],
                "prompts":{"body":"private"}}`, hash)
		case "/api/routes/project/environment":
			io.WriteString(w, `{"profile":"project","environment":null}`)
		default:
			t.Error("Неизвестный путь", path)
			w.WriteHeader(404)
		}
	})

	nav := Read(Begin(), port, []byte(`{"module":"navigation","kind":"list"}`))
	if !strings.Contains(string(nav), `"id":"terminal"`) {
		t.Fatal(string(nav))
	}
	db := Read(Begin(), port, []byte(`{"module":"db","kind":"list"}`))
	if !strings.Contains(string(db), `"profiles":[{"label":"D"`) ||
		!strings.Contains(string(db), `"engines":[{"id":"mysql"`) || strings.Contains(string(db), "private") {
		t.Fatal(string(db))
	}

	docker := Read(Begin(), port, []byte(`{"module":"docker","kind":"list"}`))
	if !strings.Contains(string(docker), `"name":"F"`) || strings.Contains(string(docker), "private") {
		t.Fatal(string(docker))
	}
	book := Read(Begin(), port, []byte(`{"module":"routes","kind":"list","profile":"project"}`))
	if !strings.Contains(string(book), `"id":"review"`) || strings.Contains(string(book), "private") {
		t.Fatal(string(book))
	}
	checks := map[string]string{
		"board": "A", "inbox": "C",
		"sandboxes": "12",
	}
	for id, title := range checks {
		args := map[string]any{
			"module":  id,
			"kind":    "list",
			"filter":  id,
			"project": "project",
		}
		if id == "board" {
			args["driver"] = "atlas"
			args["generation"] = 0
		}
		query, _ := json.Marshal(args)
		result := Read(Begin(), port, query)
		var page struct {
			Error string
			Rows  []struct{ Title, Task string }
		}
		if json.Unmarshal(result, &page) != nil || page.Error != "" || len(page.Rows) != 1 ||
			page.Rows[0].Title+page.Rows[0].Task != title || strings.Contains(string(result), "private") {
			t.Fatal(id, string(result))
		}
	}

	for _, bad := range []string{
		`{"module":"panel","kind":"list","filter":"/api/terminal"}`,
		`{"module":"routes","kind":"list","profile":"../profiles"}`,
		`{"module":"panel","kind":"list","filter":"board"}`,
		`{"module":"panel","kind":"list","filter":"inbox"}`,
		`{"module":"panel","kind":"list","filter":"db"}`,
		`{"module":"panel","kind":"list","filter":"docker"}`,
		`{"module":"panel","kind":"list","filter":"ssh"}`,
		`{"module":"ssh","kind":"open","password":"ignored"}`,
		`{"module":"sandboxes","kind":"send"}`,
		`{"module":"chats","kind":"panel","filter":"board"}`,
		`{"module":"unknown","kind":"list"}`,
	} {
		if result := Read(Begin(), port, []byte(bad)); !strings.Contains(string(result), `"error":"invalid"`) {
			t.Fatal(bad, string(result))
		}
	}
}
