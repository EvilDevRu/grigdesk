//go:build linux && !android

package chats

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"testing"

	"grigdesk.local/tools/client/core/internal/testserver"
)

// Свободный чат получает ровно один новый ход с прежней сессией.
// Чужой запуск, очередь, обычный Stop и устаревшая ревизия отсекаются до POST.
func TestResumeInterrupted(t *testing.T) {
	for _, state := range []string{"cut", "busy", "queued", "manual", "expired"} {
		t.Run(state, func(t *testing.T) {
			posts := 0
			port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case "/api/chat/store/chat/test":
					if r.URL.Query().Get("limit") != "1" {
						t.Error("Продолжение требует только последнюю реплику")
					}
					reason := "server_shutdown"
					if state == "manual" {
						reason = ""
					}
					fmt.Fprintf(w, `{"serverHistoryProtocol":1,"chat":{"id":"test","revision":5,
						"modelRef":{"model":"one","provider":"test"},"sessionId":"saved",
						"messages":[{"role":"assistant","stopped":true,"interruptedBy":%q}]},
						"window":{"offset":9,"end":10,"total":10,"hasOlder":true,"before":"nine"}}`, reason)
				case "/api/chat/active":
					switch state {
					case "busy":
						io.WriteString(w, `{"active":[{"chatKey":"test"}]}`)
					case "queued":
						io.WriteString(w, `{"active":[],"queued":[{"chatKey":"test"}]}`)
					default:
						io.WriteString(w, `{"active":[]}`)
					}
				case "/api/chat/workdir/preview":
					io.WriteString(w, `{"revision":5,"workspaceKey":"sandbox","transfer":"resume"}`)
				case "/api/chat":
					var body object
					if json.NewDecoder(r.Body).Decode(&body) != nil || body["sessionId"] != "saved" ||
						body["message"] != "Продолжай" || body["attachments"] != nil {
						t.Error("Изменён состав отправки")
					}
					posts++
					fmt.Fprintf(w, `{"accepted":true,"turnId":%q,"state":"started"}`, body["turnId"])
				default:
					t.Error(r.URL)
				}
			})
			query := Query{Kind: "send", ChatID: "test", Revision: 5, Resume: true, Text: "Продолжай"}
			if state == "expired" {
				query.Revision = 4
			}
			reply := Handle(t.Context(), port, query)
			if state == "cut" {
				if posts != 1 || reply.State != "running" {
					t.Fatal(reply, posts)
				}
			} else if posts != 0 || reply.Error != "expired" {
				t.Fatal(reply, posts)
			}
		})
	}
}
