//go:build linux && !android

package testserver

import (
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"testing"
)

// ReadOnly выдаёт временную сессию и принимает только чтение в её рамках.
// Обработчик теста определяет разрешённые пути и данные конкретного модуля.
func ReadOnly(t *testing.T, reply func(http.ResponseWriter, string)) int {
	t.Helper()
	return Session(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" {
			t.Error("Панель разрешает только чтение в сессии")
			w.WriteHeader(http.StatusForbidden)
			return
		}
		reply(w, r.URL.RequestURI())
	})
}

// Session проверяет обмен ключа окна на короткую cookie до любой команды.
// Собственный обработчик теста видит только запросы установившейся сессии.
func Session(t *testing.T, reply http.HandlerFunc) int {
	t.Helper()
	Prepare(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-GrigDesk-Api", "0.1")
		if AuthState(w, r) {
			return
		}
		key := r.Header.Get("X-GrigDesk-Window-Key")
		if r.Method == "POST" && r.URL.RequestURI() == "/api/auth/window-session?short=1" &&
			key == Key && r.Header.Get("Cookie") == "" {
			w.Header().Set("Set-Cookie", "grigdesk_sid=test; Path=/; HttpOnly; SameSite=Lax; Max-Age=600")
			return
		}
		if key != "" || r.Header.Get("Cookie") != "grigdesk_sid=test" {
			t.Error("Ожидалась cookie тестовой сессии без ключа окна")
			w.WriteHeader(http.StatusForbidden)
			return
		}

		reply(w, r)
	}))
	t.Cleanup(server.Close)
	return server.Listener.Addr().(*net.TCPAddr).Port
}

// AuthState выдаёт признак GrigDesk до обмена ключа. После входа та же
// проверка должна увидеть именно ту сессию, которую выдал стенд.
func AuthState(w http.ResponseWriter, r *http.Request) bool {
	if r.Method != "GET" || r.URL.Path != "/api/auth/state" {
		return false
	}
	if r.Header.Get("X-GrigDesk-Window-Key") != "" {
		w.WriteHeader(403)
		return true
	}

	authorized := r.Header.Get("Cookie") == "grigdesk_sid=test"
	scope := ""
	if authorized {
		scope = `,"clientScope":"fixture-scope"`
	}
	fmt.Fprintf(w, `{"method":"window-key","configured":true,"authenticated":%t%s}`, authorized, scope)
	return true
}
