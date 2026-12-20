//go:build linux && !android

package testserver

import (
	"net"
	"net/http"
	"net/http/httptest"
	"testing"
)

// ReadOnly выдаёт временную сессию и принимает только чтение в её рамках.
// Обработчик теста определяет разрешённые пути и данные конкретного модуля.
func ReadOnly(t *testing.T, reply func(http.ResponseWriter, string)) int {
	t.Helper()
	Prepare(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-GrigDesk-Api", "0.1")
		key := r.Header.Get("X-GrigDesk-Window-Key")
		if r.Method == "POST" && r.URL.RequestURI() == "/api/auth/window-session?short=1" &&
			key == Key && r.Header.Get("Cookie") == "" {
			w.Header().Set("Set-Cookie", "grigdesk_sid=test; Path=/; HttpOnly; SameSite=Lax; Max-Age=600")
			return
		}
		if r.Method != "GET" || key != "" || r.Header.Get("Cookie") != "grigdesk_sid=test" {
			t.Error("Панель разрешает только чтение в сессии")
			w.WriteHeader(http.StatusForbidden)
			return
		}

		reply(w, r.URL.RequestURI())
	}))
	t.Cleanup(server.Close)
	return server.Listener.Addr().(*net.TCPAddr).Port
}
