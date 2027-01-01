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
	verified bool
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
		if f.verified {
			f.t.Error("При проверке на сервере каталог уже есть в окне")
		}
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
		if f.verified {
			response["chatOptionsProtocol"] = 1
		}
		json.NewEncoder(w).Encode(response)
	case "POST /api/chat/session/reset":
		var body struct {
			ChatKey          string
			ModelRef         chat.ModelRef
			NextOptions      *chat.Options
			ExpectedRevision int
		}
		if json.NewDecoder(r.Body).Decode(&body) != nil || body.ChatKey != "thread" ||
			body.ModelRef.Provider != "old" || body.ModelRef.Model != "one" {
			f.t.Error("Сброс не привязан к прежней модели")
		}
		if f.verified && (body.NextOptions == nil || body.NextOptions.ModelRef.Provider != "test" ||
			body.NextOptions.Mode != "read" || body.ExpectedRevision != 5) {
			f.t.Error("Сервер не получил назначение и ревизию до сброса")
		}
		if !f.verified && (body.NextOptions != nil || body.ExpectedRevision != 0) {
			f.t.Error("Старому серверу переданы новые поля")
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
			VerifyOptions    bool
		}
		if json.NewDecoder(r.Body).Decode(&body) != nil || body.ExpectedRevision != 5+f.resets ||
			body.VerifyOptions != f.verified ||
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
		{"verified", source, &source, "read", "", 1},
		{"started", source, &source, "read", "expired", 0},
		{"tuning", target, nil, "read", "", 0},
	} {
		t.Run(test.name, func(t *testing.T) {
			f := &switchFixture{
				t:        t,
				legacy:   test.name == "legacy",
				verified: test.name == "verified" || test.name == "started",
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
				Kind:         "options",
				ChatID:       "thread",
				Revision:     5,
				ResetFrom:    test.confirm,
				DraftOptions: test.name == "started",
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

// В сохранённом пустом черновике смена исполнителя требует только PATCH
// с полным набором параметров. Начатый разговор и нулевая ревизия защищены от записи.
func TestDraftOptionsSwitchWithoutReset(t *testing.T) {
	source := chat.ModelRef{Provider: "old", Model: "one"}
	target := chat.ModelRef{Provider: "test", Model: "one"}
	for _, scenario := range []struct {
		name     string
		revision int64
		session  string
		reads    int32
		writes   int32
	}{
		{name: "пустой черновик", revision: 1, reads: 2, writes: 1},
		{name: "нулевая ревизия"},
		{name: "начатая сессия", revision: 1, session: "saved", reads: 1},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			const path = "/api/chat/store/chat/thread"
			var lock sync.Mutex
			var reads, writes int32
			record := object{
				"id": "thread", "modelRef": source, "revision": 1,
				"messages": []chat.Message{}, "sessionId": scenario.session,
			}
			port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
				lock.Lock()
				defer lock.Unlock()

				switch r.Method + " " + r.URL.Path {
				case "GET " + path:
					reads++
					response := object{
						"chat": record, "window": object{"total": 0},
						"serverHistoryProtocol": 1, "chatOptionsProtocol": 1,
					}
					json.NewEncoder(w).Encode(response)
				case "PATCH " + path:
					writes++
					var body struct {
						Patch            map[string]json.RawMessage
						ExpectedRevision int64
						VerifyOptions    bool
					}
					err := json.NewDecoder(r.Body).Decode(&body)
					var ref chat.ModelRef
					if err != nil || !body.VerifyOptions || body.ExpectedRevision != 1 ||
						json.Unmarshal(body.Patch["modelRef"], &ref) != nil || ref != target ||
						string(body.Patch["mode"]) != `"read"` || string(body.Patch["effort"]) != `"high"` ||
						string(body.Patch["speed"]) != "null" {
						t.Error("Ожидались полные параметры назначения для первой ревизии", body, err)
					}
					for key, value := range body.Patch {
						record[key] = value
					}
					record["revision"] = 2
					json.NewEncoder(w).Encode(object{"head": record})
				default:
					t.Error("Лишний запрос", r.Method, r.URL)
					w.WriteHeader(http.StatusBadRequest)
				}
			})

			page := Handle(t.Context(), port, Query{
				Kind: "options", ChatID: "thread", Revision: scenario.revision, DraftOptions: true,
				ResetFrom: &source,
				Options:   chat.Options{ModelRef: target, Mode: "read", Effort: "high"},
			})
			lock.Lock()
			defer lock.Unlock()
			if reads != scenario.reads || writes != scenario.writes {
				t.Fatal("Чтений и записей", reads, writes)
			}
			if scenario.writes == 0 {
				if page.Error != "expired" {
					t.Fatal(page)
				}
			} else if page.Error != "" || page.Chat == nil || page.Chat.ModelRef != target || page.Chat.Revision != 2 {
				t.Fatal(page)
			}
		})
	}
}

// Подтверждённый список позволяет сразу записать чат. После потери потока
// уточняем возможности сервера, но в обоих случаях не читаем каталог второй раз.
func TestNewChatChecksOptionsAtWrite(t *testing.T) {
	for name, ready := range map[string]bool{"ready": true, "reconnect": false} {
		t.Run(name, func(t *testing.T) {
			port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
				if !ready && r.Method == "GET" && r.URL.Path == "/api/chat/store/list" &&
					r.URL.Query().Get("limit") == "1" {
					io.WriteString(w, `{"serverHistoryProtocol":1,"chatOptionsProtocol":1}`)
					return
				}

				var body struct {
					Patch            chat.Options
					VerifyOptions    bool
					ExpectedRevision *int
				}
				if r.Method != "PATCH" || json.NewDecoder(r.Body).Decode(&body) != nil ||
					!body.VerifyOptions || body.ExpectedRevision == nil || *body.ExpectedRevision != 0 ||
					body.Patch.ModelRef.Provider != "test" || body.Patch.Mode != "read" {
					t.Error("Ожидалась запись с проверкой выбранного исполнителя", r.Method, r.URL, body)
				}
				w.WriteHeader(http.StatusConflict)
				io.WriteString(w, `{"error":"chat_options_unavailable"}`)
			})

			page := Handle(t.Context(), port, Query{
				Kind:             "new",
				ListTurnReady:    ready,
				ListOptionsReady: ready,
				Options: chat.Options{
					ModelRef: chat.ModelRef{Provider: "test", Model: "one"},
					Mode:     "read",
				},
			})
			if page.Error != "noModel" || page.Chat != nil {
				t.Fatal(page)
			}
		})
	}
}
