//go:build linux && !android

package chats

import (
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"grigdesk.local/tools/client/core/internal/chat"
	"grigdesk.local/tools/client/core/internal/testserver"
)

// Во время очистки временно недоступна только лента. При удалении
// пропадает и карточка, даже если уведомление потерялось при разрыве связи.
func TestMissingChat(t *testing.T) {
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		switch path {
		case "/api/chat/store/chat/gone?window=1", "/api/chat/store/head/gone",
			"/api/chat/store/chat/clearing?window=1":
			w.WriteHeader(http.StatusNotFound)
			io.WriteString(w, `{"error":"no_chat"}`)
		case "/api/chat/store/head/clearing":
			io.WriteString(w, `{"head":{"id":"clearing","revision":2}}`)
		default:
			t.Error(path)
		}
	})
	for id, expected := range map[string]string{"gone": "missingChat", "clearing": "expired"} {
		page := Handle(t.Context(), port, Query{Kind: "history", ChatID: id})
		if page.Error != expected {
			t.Fatalf("%s: получено %s вместо %s", id, page.Error, expected)
		}
	}
}

// Один синтетический HTTP-сервер проверяет обмен на сессию, активный фильтр
// и получение ранних сообщений. Другие методы и запросы считаются ошибкой.
func TestLocalReader(t *testing.T) {
	testserver.Prepare(t)
	var sessions atomic.Int32
	handler := func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-GrigDesk-Api", "0.1")
		if testserver.AuthState(w, r) {
			return
		}
		key := r.Header.Get("X-GrigDesk-Window-Key")
		if r.Method == "POST" && r.URL.RequestURI() == "/api/auth/window-session?short=1" {
			sessions.Add(1)
			if key != testserver.Key || r.Header.Get("Cookie") != "" {
				t.Error("Неверные заголовки при входе")
			}
			w.Header().Set("Set-Cookie", "grigdesk_sid=test; Path=/; HttpOnly; SameSite=Lax; Max-Age=600")
			return
		}
		if r.Method != "GET" || key != "" || r.Header.Get("Cookie") != "grigdesk_sid=test" {
			t.Error("Неверные заголовки при чтении")
		}

		switch r.URL.Path {
		case "/api/chat/store/list":
			p := r.URL.Query()
			if p.Get("page") != "1" || p.Get("archived") != "1" || p.Get("limit") != "40" ||
				p.Get("q") != "A & B" || p.Get("cursor") != "more:40" {
				t.Error("Неверная выборка")
			}
			io.WriteString(w, `{"listProtocol":2,"historyWindowProtocol":1,"sessions":[],
                "archived":[{"id":"a","title":"A","snippetSource":"B","previewSource":"other"}],
                "page":{"hasMore":false,"nextCursor":null}}`)
		case "/api/chat/store/chat/a":
			if r.URL.Query().Get("before") != "next" || r.URL.Query().Get("window") != "1" {
				t.Error("Неверное окно")
			}
			io.WriteString(w, `{"chat":{"id":"a","messages":[{"role":"user","text":"<i>проверка</i>"}]},
                "window":{"offset":0,"end":1,"total":6,"hasOlder":false,"before":null}}`)
		case "/api/chat/store/chat/expired":
			w.WriteHeader(409)
		case "/api/chat/store/chat/version":
			w.Header().Set("X-GrigDesk-Api", "1.0")
			w.WriteHeader(200)
		case "/api/chat/store/chat/redirect":
			http.Redirect(w, r, "/other", 302)
		case "/api/chat/store/chat/lost":
			w.WriteHeader(401)
		default:
			t.Error("Лишний запрос")
			w.WriteHeader(400)
		}
	}

	srv := httptest.NewServer(http.HandlerFunc(handler))
	defer srv.Close()

	ctx := t.Context()
	port := srv.Listener.Addr().(*net.TCPAddr).Port
	result := Handle(ctx, port, Query{Kind: "list", Archived: true, Search: "A & B", Cursor: "more:40"})
	if result.Error != "" || result.Rows.([]chat.Head)[0].Preview != "B" {
		t.Fatal(result)
	}
	result = Handle(ctx, port, Query{Kind: "history", ChatID: "a", Cursor: "next"})
	if result.Error != "" || result.Rows.([]chat.HistoryRow)[0].Text != "<i>проверка</i>" {
		t.Fatal(result)
	}

	for _, pair := range [][2]string{
		{"expired", "expired"}, {"version", "invalid"}, {"redirect", "offline"}, {"lost", "access"},
	} {
		if Handle(ctx, port, Query{Kind: "history", ChatID: pair[0]}).Error != pair[1] {
			t.Fatal(pair[0])
		}
	}
	if sessions.Load() != 1 {
		t.Fatal("Неожиданный повтор входа")
	}

	Handle(ctx, port, Query{Kind: "history", ChatID: "expired"})
	if sessions.Load() != 2 {
		t.Fatal("Отказ авторизации не сбросил cookie")
	}
}

// Удаление выполняется только по проверенному адресу и с подтверждением сервера.
// Отсутствие записи после удаления на другом устройстве тоже является успехом.
func TestDeleteChat(t *testing.T) {
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "DELETE" || r.Header.Get("Origin") != "http://"+r.Host || r.ContentLength != 0 {
			t.Error("Ожидался DELETE без тела из окна клиента")
		}
		switch r.URL.RequestURI() {
		case "/api/chat/store/chat/selected":
			io.WriteString(w, `{"ok":true,"removed":true}`)
		case "/api/chat/store/chat/gone":
			io.WriteString(w, `{"ok":true,"removed":false}`)
		case "/api/chat/store/chat/busy":
			w.WriteHeader(http.StatusConflict)
			io.WriteString(w, `{"error":"chat_busy"}`)
		case "/api/chat/store/chat/unknown":
			io.WriteString(w, `{"ok":true}`)
		default:
			t.Error(r.URL.RequestURI())
		}
	})

	for id, reason := range map[string]string{
		"selected": "",
		"gone":     "",
		"busy":     "chatListBusy",
		"unknown":  "invalid",
		"../chat":  "invalid",
		"":         "invalid",
	} {
		result := Handle(t.Context(), port, Query{Kind: "delete", ChatID: id})
		if result.Error != reason || (reason == "" && result.ChatID != id) ||
			(reason != "" && result.ChatID != "") {
			t.Fatalf("Удаление %q: %+v", id, result)
		}
	}
}
