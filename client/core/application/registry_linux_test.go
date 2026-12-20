//go:build linux && !android

package application

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"

	"grigdesk.local/tools/client/core/internal/testserver"
)

// В тесте работает только временный HTTP-сервер. Проверяем, что открытие
// навигации не читает содержимое панелей, а выбор посылает только разрешённые GET.
func TestPanelReads(t *testing.T) {
	hash := strings.Repeat("a", 64)
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		switch path {
		case "/api/plugins":
			io.WriteString(w, `{"plugins":[]}`)
		case "/api/tracker/dashboard":
			io.WriteString(w, `{"tasks":[{"id":"12","title":"A","status":2,"source":"board"}]}`)
		case "/api/tracker/task-shelf":
			io.WriteString(w, `{"entries":[{"taskId":"12","title":"B","snapshot":{"note":"private"}}]}`)
		case "/api/inbox":
			io.WriteString(w, `{"items":[{"source":{"title":"C"},"messages":[{"text":"private"}]}]}`)
		case "/api/db/engines":
			io.WriteString(w, `{"engines":[{"id":"mysql","label":"MySQL"}]}`)
		case "/api/db/profiles":
			io.WriteString(w, `{"profiles":[{"label":"D","password":"private","engine":"mysql"}]}`)
		case "/api/ssh/connections":
			io.WriteString(w, `{"connections":[{"label":"E","role":"dev","host":"private"}]}`)
		case "/api/docker/overview":
			io.WriteString(w, `{"containers":[{"name":"F","image":"image","command":"private"}]}`)
		case "/api/sandboxes":
			io.WriteString(w, `{"sandboxes":[{"task":"12","profile":"project","repos":["private"]}]}`)
		case "/api/routes/project/revisions":
			fmt.Fprintf(w, `{"profile":"project","currentCatalogHash":%q}`, hash)
		case "/api/routes/project/catalog/" + hash:
			fmt.Fprintf(w, `{"catalogHash":%q,"catalog":{"profile":"project","routes":{"review":%q}}}`, hash, hash)
		default:
			t.Error("Неизвестный путь", path)
			w.WriteHeader(404)
		}
	})

	nav := Dispatch(port, []byte(`{"module":"navigation","kind":"list"}`))
	if !strings.Contains(string(nav), `"id":"terminal"`) {
		t.Fatal(string(nav))
	}
	db := Dispatch(port, []byte(`{"module":"db","kind":"list"}`))
	if !strings.Contains(string(db), `"profiles":[{"label":"D"`) ||
		!strings.Contains(string(db), `"engines":[{"id":"mysql"`) || strings.Contains(string(db), "private") {
		t.Fatal(string(db))
	}

	checks := map[string]string{
		"board": "A", "shelf": "B", "inbox": "C", "ssh": "E", "docker": "F",
		"sandboxes": "12", "routes": "review",
	}
	for id, title := range checks {
		module := "panel"
		if id == "board" || id == "sandboxes" {
			module = id
		}
		args := map[string]string{
			"module":  module,
			"kind":    "list",
			"filter":  id,
			"project": "project",
		}
		query, _ := json.Marshal(args)
		result := Dispatch(port, query)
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
		`{"module":"panel","kind":"list","filter":"routes","project":"../profiles"}`,
		`{"module":"panel","kind":"list","filter":"board"}`,
		`{"module":"panel","kind":"list","filter":"db"}`,
		`{"module":"sandboxes","kind":"send"}`,
		`{"module":"chats","kind":"panel","filter":"board"}`,
		`{"module":"unknown","kind":"list"}`,
	} {
		if result := Dispatch(port, []byte(bad)); !strings.Contains(string(result), `"error":"invalid"`) {
			t.Fatal(bad, string(result))
		}
	}
}
