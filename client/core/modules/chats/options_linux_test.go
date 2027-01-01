//go:build linux && !android

package chats

import (
	"encoding/json"
	"io"
	"net/http"
	"sync"
	"testing"

	"grigdesk.local/tools/client/core/internal/chat"
	"grigdesk.local/tools/client/core/internal/testserver"
)

type switchFixture struct {
	sync.Mutex
	t        *testing.T
	legacy   bool
	reject   bool
	conflict bool
	resets   int
	writes   int
	record   object
}

// Идентификатор модели одинаков у двух исполнителей. Служебная память у первого
// живёт на сервере и не обязана отражаться в поле sessionId окна.
func (f *switchFixture) serve(w http.ResponseWriter, r *http.Request) {
	f.Lock()
	defer f.Unlock()

	switch r.Method + " " + r.URL.Path {
	case "GET /api/providers":
		if r.URL.RawQuery != "wait=1&chatProvider=test" {
			f.t.Error("Ожидалась проверка выбранного исполнителя", r.URL.RawQuery)
		}
		io.WriteString(w, sampleModels)
	case "GET /api/chat/store/chat/thread":
		if r.URL.Query().Get("limit") != "1" || r.URL.Query().Get("window") != "1" {
			f.t.Error("Для проверки настроек достаточно последней реплики", r.URL.RawQuery)
		}
		window := object{
			"offset":   39,
			"end":      40,
			"total":    40,
			"hasOlder": true,
			"before":   "earlier",
			"baseHash": f.record["revision"],
		}
		response := object{"chat": f.record, "window": window}
		if !f.legacy {
			response["serverHistoryProtocol"] = 1
		}
		json.NewEncoder(w).Encode(response)
	case "POST /api/chat/session/reset":
		var body struct {
			ChatKey  string
			ModelRef chat.ModelRef
		}
		if json.NewDecoder(r.Body).Decode(&body) != nil || body.ChatKey != "thread" ||
			body.ModelRef.Provider != "old" || body.ModelRef.Model != "one" {
			f.t.Error("Сброс не привязан к прежней модели")
		}
		f.resets++
		if f.reject {
			io.WriteString(w, `{"ok":true,"reset":false}`)
			return
		}
		f.record["pendingSeed"] = ""
		f.record["revision"] = 6
		if f.conflict {
			f.record["revision"] = 7
		}
		io.WriteString(w, `{"ok":true,"reset":true}`)
	case "PATCH /api/chat/store/chat/thread":
		var body struct {
			Patch            object
			ExpectedRevision int
		}
		if json.NewDecoder(r.Body).Decode(&body) != nil || body.ExpectedRevision != 5+f.resets ||
			body.Patch["mode"] != "read" || body.Patch["taskId"] != nil || body.Patch["messages"] != nil ||
			body.Patch["pendingSeed"] != nil {
			f.t.Error("Ожидались только настройки для свежей ревизии")
		}
		f.writes++
		for key, value := range body.Patch {
			f.record[key] = value
		}
		f.record["revision"] = body.ExpectedRevision + 1
		json.NewEncoder(w).Encode(object{"head": f.record})
	default:
		f.t.Error("Неожиданный запрос", r.Method, r.URL.Path)
		w.WriteHeader(http.StatusBadRequest)
	}
}

// Отмена, отказ сервера и смена ревизии не должны приводить к записи модели.
// Тот же исполнитель сохраняет память даже при изменении скорости и усилия.
func TestChatOptions(t *testing.T) {
	source := chat.ModelRef{Provider: "old", Model: "one"}
	target := chat.ModelRef{Provider: "test", Model: "one"}
	for _, test := range []struct {
		name    string
		source  chat.ModelRef
		confirm *chat.ModelRef
		mode    string
		failure string
		resets  int
	}{
		{"legacy", source, &source, "read", "incompatible", 0},
		{"unconfirmed", source, nil, "read", "expired", 0},
		{"wrongSource", source, &target, "read", "expired", 0},
		{"unsupported", source, &source, "danger", "noModel", 0},
		{"reject", source, &source, "read", "invalid", 1},
		{"conflict", source, &source, "read", "modelAfterReset", 1},
		{"confirmed", source, &source, "read", "", 1},
		{"tuning", target, nil, "read", "", 0},
	} {
		t.Run(test.name, func(t *testing.T) {
			f := &switchFixture{
				t:        t,
				legacy:   test.name == "legacy",
				conflict: test.name == "conflict",
				reject:   test.name == "reject",
				record: object{
					"id":          "thread",
					"modelRef":    test.source,
					"mode":        "read",
					"revision":    5,
					"pendingSeed": "старое состояние",
					"taskId":      "123",
					"messages":    []object{{"role": "user", "text": "текст"}},
				},
			}
			port := testserver.Session(t, f.serve)
			page := Handle(t.Context(), port, Query{
				Kind:      "options",
				ChatID:    "thread",
				Revision:  5,
				ResetFrom: test.confirm,
				Options: chat.Options{
					ModelRef: target,
					Mode:     test.mode,
					Speed:    "fast",
					Effort:   "high",
				},
			})

			f.Lock()
			defer f.Unlock()
			if page.Error != test.failure || f.resets != test.resets {
				t.Fatal(page, f.resets)
			}
			if test.failure != "" {
				if f.writes != 0 {
					t.Fatal("Отказ не остановил запись")
				}
				return
			}
			if f.writes != 1 || page.Chat == nil || page.Chat.ModelRef != target ||
				page.Chat.Revision != int64(6+test.resets) || page.Chat.Speed != "fast" {
				t.Fatal(page, f.writes)
			}
		})
	}
}
