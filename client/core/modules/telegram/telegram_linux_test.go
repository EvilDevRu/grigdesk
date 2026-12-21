//go:build linux && !android

package telegram

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"

	"grigdesk.local/tools/client/core/internal/testserver"
)

const sampleBot = 819123456
const forum = -1001951034501

var version = "telegram-rules-v1:" + strings.Repeat("a", 64)

// Данные статуса намеренно содержат лишние поля. Ключи и необработанный
// текст ошибок провайдера не должны пережить границу Go → QML.
func TestOverview(t *testing.T) {
	var statusCalls atomic.Int32
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		switch path {
		case "/api/telegram/status":
			statusCalls.Add(1)
			io.WriteString(w, `{
                "bot":{"botId":819123456,"configured":true,"username":"safe","token":"hidden"},
                "connection":"connected",
                "poll":{"running":true,"lastError":{"code":"failure","message":"hidden"}},
                "pult":{"pending":true,"code":"hidden"}
            }`)
		case "/api/telegram/chats":
			w.Write(example.Chats)
		case "/api/telegram/chats/-1001951034501/topics":
			w.Write(example.Topics)
		case "/api/telegram/rules":
			w.Write(example.Rules)
		case "/api/inbox/status":
			w.WriteHeader(http.StatusNotFound)
		case "/api/tracker/groups":
			io.WriteString(w, `{"groups":[{"id":"11","name":"North","private":"hidden"}]}`)
		case "/api/tracker/users":
			w.WriteHeader(http.StatusBadGateway)
		default:
			t.Error("Лишний запрос", path)
		}
	})
	page := Handle(t.Context(), port, Query{Kind: "list"})
	data, _ := json.Marshal(page)

	if page.Error != "" || page.Channel != nil || page.Policy == nil || page.Status.Bot.BotID != sampleBot ||
		!page.Status.Pult.Pending || statusCalls.Load() != 2 || bytes.Contains(data, []byte("hidden")) {
		t.Fatal(string(data))
	}

	topics := Handle(t.Context(), port, Query{Kind: "topics", BotID: sampleBot, ChatID: forum})
	contacts := Handle(t.Context(), port, Query{Kind: "tracker"})

	if len(topics.Topics) != 3 || topics.Topics[0].ID != 124 || !contacts.Partial ||
		len(contacts.Groups) != 1 || contacts.Groups[0].ID.String() != "11" {
		t.Fatal(topics, contacts)
	}
}

// Даже успешный старый ответ выбрасывается при переключении аккаунта.
// У нового бота может быть чат с таким же номером и названием.
func TestChangedOwner(t *testing.T) {
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		if path == "/api/telegram/status" {
			w.Write(example.Status)
			return
		}
		w.Write(example.Topics)
	})
	page := Handle(t.Context(), port, Query{Kind: "topics", BotID: 1, ChatID: forum})

	if page.Error != "tgChanged" || page.Topics != nil {
		t.Fatal(page)
	}
}

func checkOrigin(t *testing.T, r *http.Request) {
	t.Helper()
	if r.Header.Get("Origin") != "http://"+r.Host || r.Header.Get("Content-Type") != "application/json" {
		t.Error("Отсутствует заголовок локальной записи")
	}
}

// Сохранение формы правит единственную строку. Свойства из веб-интерфейса
// сохраняются и в выбранном правиле, и в соседнем. Опция агента всегда отдельна.
func TestHumanRules(t *testing.T) {
	const policy = `{
        "projects":["north"],
        "rules":[
            {"project":"north","chatId":-987,"username":null,"threadId":8,"title":"Test","kind":"bug",
             "draft":"auto","autoLaunch":{"route":"review","enabled":true},"agentSearch":true},
            {"project":"old","chatId":null,"username":"publicName","kind":"bug","agentSearch":false,
             "otherSetting":45}
        ],
        "policyFingerprint":"%s"
    }`
	var writes atomic.Int32
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "GET" && r.URL.Path == "/api/telegram/rules" {
			fmt.Fprintf(w, policy, version)
			return
		}
		checkOrigin(t, r)
		writes.Add(1)
		var body map[string]any

		if r.Method != "PUT" || r.URL.Path != "/api/telegram/rules" ||
			json.NewDecoder(r.Body).Decode(&body) != nil || len(body) != 3 ||
			body["policyFingerprint"] != version || body["botId"] != float64(sampleBot) {
			t.Error(body)
			return
		}

		rows := body["rules"].([]any)
		for _, raw := range rows {
			if _, found := raw.(map[string]any)["agentSearch"]; found {
				t.Error("Обычная запись содержит agentSearch")
			}
		}

		first := rows[0].(map[string]any)
		last := rows[1].(map[string]any)
		if first["chatId"] != float64(-987) || first["threadId"] != float64(8) ||
			first["draft"] != "auto" || first["autoLaunch"].(map[string]any)["route"] != "review" ||
			first["kind"] != "wish" || first["notifyTaskCreated"] != true || last["otherSetting"] != float64(45) {
			t.Error(rows)
		}
		fmt.Fprintf(w, `{"ok":true,"policyFingerprint":"%s"}`, version)
	})
	i := 0
	q := Query{
		Kind:        "save",
		Fingerprint: version,
		BotID:       sampleBot,
		Index:       &i,
		Rule: &Rule{
			Address: Address{Project: "north"},
			Kind:    "wish",
			Notify:  true,
			Agent:   true,
		},
	}

	if page := Handle(t.Context(), port, q); page.Error != "" {
		t.Fatal(page)
	}
	q.Fingerprint = "telegram-rules-v1:" + strings.Repeat("b", 64)
	if page := Handle(t.Context(), port, q); page.Error != "tgChanged" || writes.Load() != 1 {
		t.Fatal("Запись поверх чужой версии", page, writes.Load())
	}
}

// Адрес agent-search берётся из подтверждённого снимка, а не из полей
// редактируемой формы. Обрыв записи не вызывает повторного PUT.
func TestSeparateAgentGrant(t *testing.T) {
	var writes atomic.Int32
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "GET" {
			w.Write(example.Rules)
			return
		}
		checkOrigin(t, r)
		writes.Add(1)
		var body map[string]any
		if r.Method != "PUT" || r.URL.Path != "/api/telegram/rules/agent-search" ||
			json.NewDecoder(r.Body).Decode(&body) != nil || len(body) != 4 || body["enabled"] != true ||
			body["expectedPolicyFingerprint"] != "telegram-rules-v1:"+strings.Repeat("e", 64) {
			t.Error(body)
			return
		}
		ref := body["rule"].(map[string]any)

		if len(ref) != 4 || ref["project"] != "mayak-web" || ref["chatId"] != float64(forum) ||
			ref["threadId"] != float64(124) || ref["username"] != nil {
			t.Error(ref)
		}
		w.WriteHeader(http.StatusBadGateway)
	})
	index := 0
	grant := true
	q := Query{
		Kind:        "agent",
		BotID:       sampleBot,
		Enabled:     &grant,
		Index:       &index,
		Fingerprint: "telegram-rules-v1:" + strings.Repeat("e", 64),
		Rule:        &Rule{Address: Address{Project: "other"}},
	}

	if page := Handle(t.Context(), port, q); page.Error != "tgUncertain" || writes.Load() != 1 {
		t.Fatal(page, writes.Load())
	}
}

// Разные ресурсы ожидают разные точные тела. Особенно важны явный ноль
// версии активации и null при отвязке служебного чата.
func TestControl(t *testing.T) {
	zero := int64(0)
	cases := []struct {
		kind   string
		path   string
		chat   int64
		body   string
		secret string
	}{
		{"activate", "inbox/channels/telegram/activate", 0, `{"activationVersion":0}`, ""},
		{"deactivate", "inbox/channels/telegram/deactivate", 0, `{"activationVersion":0}`, ""},
		{"recheck", "telegram/recheck", 0, "{}", ""},
		{"disconnect", "telegram/disconnect", 0, "{}", ""},
		{"service-chat", "telegram/service-chat", 0, `{"botId":819123456,"chatId":null}`, ""},
		{"service-chat", "telegram/service-chat", 13, `{"botId":819123456,"chatId":13}`, ""},
		{"pult", "telegram/pult", 13, `{"botId":819123456,"chatId":13}`, ""},
		{"disable", "telegram/pult/disable", 0, `{"botId":819123456}`, ""},
		{"confirm", "telegram/pult/confirm", 0, `{"botId":819123456,"code":"012345"}`, "012345"},
		{"connect", "telegram/connect", 0, `{"token":"12345:01234567890123456789"}`, "12345:01234567890123456789"},
	}

	for _, tc := range cases {
		t.Run(tc.kind, func(t *testing.T) {
			port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
				if r.Method == "GET" && r.URL.Path == prefix+"status" {
					w.Write(example.Status)
					return
				}
				checkOrigin(t, r)
				data, _ := io.ReadAll(r.Body)
				if r.Method != "POST" || r.URL.RequestURI() != "/api/"+tc.path || string(data) != tc.body {
					t.Error("Неверные путь или тело", tc.kind)
				}
				if tc.kind == "activate" || tc.kind == "deactivate" {
					participation := "active"
					if tc.kind == "deactivate" {
						participation = "deactivated"
					}
					fmt.Fprintf(w, `{"channel":{"id":"telegram"},"activation":{"participation":"%s"}}`,
						participation)
					return
				}
				io.WriteString(w, `{"ok":true}`)
			})
			q := Query{
				Kind:              tc.kind,
				ChatID:            tc.chat,
				BotID:             sampleBot,
				ActivationVersion: &zero,
			}
			var page Page

			if tc.secret != "" {
				page = Secret(t.Context(), port, q, []byte(tc.secret))
			} else {
				page = Handle(t.Context(), port, q)
			}

			if page.Error != "" {
				t.Fatal(page)
			}
		})
	}
}

// Неверный адрес, чужой тип операции и пропуск секрета должны остановиться
// до сетевого вызова даже при наличии временной сессии.
func TestInvalidRequests(t *testing.T) {
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		t.Error("Неожиданный сетевой вызов", r.URL.Path)
	})
	for _, q := range []Query{
		{Kind: "pult", ChatID: forum, BotID: sampleBot},
		{Kind: "confirm", BotID: sampleBot},
		{Kind: "connect"},
		{Kind: "../../test", BotID: sampleBot},
		{Kind: "source", BotID: sampleBot, ChatID: 0},
		{Kind: "topics", BotID: sampleBot, ChatID: maxID + 1},
		{Kind: "remove", BotID: sampleBot},
	} {
		if result := Handle(t.Context(), port, q); result.Error == "" {
			t.Error(q.Kind)
		}
	}
}
