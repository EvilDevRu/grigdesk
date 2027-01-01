//go:build linux && !android

package chats

import (
	"encoding/json"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"

	"grigdesk.local/tools/client/core/internal/testserver"
)

// Повторное открытие и чтение перед отправкой должны получить один и тот же
// специальный чат проекта. Обычная беседа или задача не могут его заменить.
func TestRouteChannel(t *testing.T) {
	for _, mode := range []string{"ok", "purpose", "profile", "task", "archived", "changed"} {
		t.Run(mode, func(t *testing.T) {
			var ensures atomic.Int32
			port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
				switch r.Method + " " + r.URL.RequestURI() {
				case "POST /api/chat/store/ensure?window=1":
					ensures.Add(1)
					var body map[string]string
					if json.NewDecoder(r.Body).Decode(&body) != nil || len(body) != 2 ||
						body["purpose"] != routePurpose || body["profile"] != "atlas" {
						t.Errorf("Неожиданные параметры разговора %v", body)
					}
				case "GET /api/chat/store/chat/editor?limit=1&window=1":
				default:
					t.Errorf("Неожиданная запись %s", r.URL)
					w.WriteHeader(http.StatusBadRequest)
					return
				}
				chat := object{
					"id":              "editor",
					"revision":        7,
					"purpose":         routePurpose,
					"logicalIdentity": "route-editor:atlas",
					"messages":        []any{},
				}
				switch mode {
				case "profile":
					chat["logicalIdentity"] = "route-editor:another"
				case "purpose":
					chat["purpose"] = "task"
				case "task":
					chat["taskId"] = 42
				case "archived":
					chat["archived"] = true
				case "changed":
					if r.Method == "GET" {
						delete(chat, "logicalIdentity")
					}
				}
				json.NewEncoder(w).Encode(object{
					"chat":                  chat,
					"window":                object{},
					"serverHistoryProtocol": 1,
				})
			})
			q := Query{Kind: "routeOpen", RouteProfile: "atlas"}
			page := Handle(t.Context(), port, q)
			if ensures.Load() != 1 {
				t.Fatal("Редактор не должен создавать дополнительные чаты")
			}
			if mode != "ok" && mode != "changed" {
				if page.Error != "routeChatChanged" || page.Chat != nil {
					t.Fatalf("Показан чужой диалог %+v", page)
				}
				return
			}
			if page.Error != "" || page.Chat == nil || page.Chat.ID != "editor" {
				t.Fatal(page)
			}
			q.Kind = "send"
			q.Revision = page.Chat.Revision
			q.ChatID = page.Chat.ID
			_, _, failure := current(t.Context(), port, q)
			if mode == "ok" && failure != "" || mode == "changed" && failure != "routeChatChanged" {
				t.Fatalf("Неверная проверка назначения перед записью %q", failure)
			}
		})
	}
}

func TestRouteProfile(t *testing.T) {
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		t.Error("Недопустимый профиль отправлен на сервер")
	})
	for _, profile := range []string{"", "../atlas", "a?", "a/b", strings.Repeat("x", 42)} {
		q := Query{Kind: "routeOpen", RouteProfile: profile}
		if got := Handle(t.Context(), port, q); got.Error != "invalid" {
			t.Errorf("Принят профиль %q", profile)
		}
	}
}
