//go:build linux && !android

package board

import (
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
)

// Одна команда отправляет ровно одну запись в выбранное подключение.
// Проверяем оба варианта подтверждения статуса и отказ без автоповтора.
func TestCommands(t *testing.T) {
	saved := fmt.Sprintf(`{"scope":"%s","taskIds":["12"],"revision":1,"initialized":true}`, scope)
	for _, test := range []struct {
		kind, method, path, body, result, failure string
	}{
		{"favorite", "PUT", "task-favorites/12", "{}", saved, ""},
		{"seen", "POST", "task-seen", `"taskIds":["12"]`, saved, ""},
		{"shelf", "PUT", "task-shelf/12", `"createIfMissing":true`,
			fmt.Sprintf(`{"scope":"%s","revision":2,"entries":[{"taskId":"12"}]}`, scope), ""},
		{"shelf", "PUT", "task-shelf/12", "manual", saved, "boardUnconfirmed"},
		{"create", "POST", "tasks", `"groupId":"3"`, `{"ok":true,"id":71}`, ""},
		{"comment", "POST", "task/12/comment", `"text":"Hello"`, `{"ok":true}`, ""},
		{"check", "PUT", "task/12/checklist/7", `"complete":true`, `true`, ""},
		{"complete", "POST", "task/12/complete", "{}", `{"ok":true}`, ""},
		{"renew", "POST", "task/12/renew", "{}", `{"id":12,"title":"Updated"}`, ""},
		{"approve", "POST", "task/12/approve", "{}", `{"ok":true}`, ""},
		{"disapprove", "POST", "task/12/disapprove", "{}", `{"id":"13","title":"Other"}`, "boardUnconfirmed"},
		{"analyze", "POST", "/api/tasks/12/analyze", `"source":"atlas@` + scope + `"`, `{"outcome":"queued"}`, ""},
		{"start", "POST", "task/12/timer/start", "{}", `{"ok":true}`, ""},
		{"pause", "POST", "task/12/timer/pause", "{}", `{"ok":false}`, "boardUnconfirmed"},
		{"stop", "POST", "task/12/timer/stop", "{}", "", "boardUnconfirmed"},
	} {
		t.Run(test.kind, func(t *testing.T) {
			var writes atomic.Int32
			port := serve(t, func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/api/tracker/atlas/context" {
					fmt.Fprintf(w, `{"generation":0,"source":"atlas@%s","capabilities":{
						"create":true,"projects":true,"complete":true,"renew":true,"timer":true,
						"review":true,"comments":true,"checklist":true}}`, scope)
					return
				}
				writes.Add(1)
				path := test.path
				if !strings.HasPrefix(path, "/") {
					path = "/api/tracker/atlas/" + path
				}
				body, _ := io.ReadAll(r.Body)
				if r.Method != test.method || r.URL.Path != path || !strings.Contains(string(body), test.body) {
					t.Error(r.Method, r.URL.Path, string(body))
				}
				if test.result == "" {
					w.WriteHeader(502)
				}
				io.WriteString(w, test.result)
			})
			q := query(test.kind)
			q.Item, q.Value, q.Text, q.Title, q.Group = "7", true, "Hello", "Task", "3"
			p := Handle(t.Context(), port, q)
			if p.Error != test.failure || p.Changed != (test.failure == "") || writes.Load() != 1 {
				t.Fatal(p, writes.Load())
			}
			if q.Kind == "create" && p.ID != "71" {
				t.Fatal(p)
			}
		})
	}
}
