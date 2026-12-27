//go:build linux && !android

package transport

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"sync/atomic"
	"testing"
	"time"

	"grigdesk.local/tools/client/core/internal/testserver"
)

// При неверных правах или ссылке на ключ клиент прекращает вход,
// даже когда файл можно прочитать от имени текущего пользователя.
func TestPrivateKey(t *testing.T) {
	path := testserver.Prepare(t)
	if windowKey(1) != testserver.Key {
		t.Fatal("Тестовый ключ недоступен")
	}
	if err := os.Chmod(path, 0644); err != nil {
		t.Fatal(err)
	}
	if windowKey(1) != "" {
		t.Fatal("Неприватный файл принят")
	}
	if err := os.Chmod(path, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(path, path+"-link"); err != nil {
		t.Fatal(err)
	}
	t.Setenv("GRIGDESK_WINDOW_KEY_PATH", path+"-link")
	if windowKey(1) != "" {
		t.Fatal("Ссылка принята")
	}
}

// Случайный HTTP-сервис с корректным статусом 200 не должен получить
// ключ окна или перенаправить запрос к другому получателю.
func TestUnknownListenerGetsNoKey(t *testing.T) {
	testserver.Prepare(t)
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.Method != "GET" || r.URL.Path != "/api/auth/state" ||
			r.Header.Get("X-GrigDesk-Window-Key") != "" || r.Header.Get("Cookie") != "" {
			t.Error("До проверки сервера отправлены приватные данные или посторонний запрос")
		}
		fmt.Fprint(w, `{"status":"ok"}`)
	}))
	defer server.Close()
	port := server.Listener.Addr().(*net.TCPAddr).Port
	if failure := CheckLocal(t.Context(), port); failure != "portConflict" || calls.Load() != 1 {
		t.Fatal(failure, calls.Load())
	}
}

// После перезапуска у сервера больше нет прежней сессии. Восстановление
// повторяет только обмен ключа, даже если отказ пришёл на запись.
func TestLostSessionRenewsWithoutRetryingWrite(t *testing.T) {
	testserver.Prepare(t)
	var logins, writes atomic.Int32
	var expired atomic.Bool
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-GrigDesk-Api", "0.1")
		if r.URL.Path == "/api/auth/window-session" && r.Header.Get("X-GrigDesk-Window-Key") == testserver.Key {
			logins.Add(1)
			expired.Store(false)
			w.Header().Set("Set-Cookie", "grigdesk_sid=test; Path=/; HttpOnly; SameSite=Lax; Max-Age=600")
			return
		}
		if r.URL.Path == "/api/action" && r.Method == "POST" {
			writes.Add(1)
			w.WriteHeader(401)
			return
		}
		if expired.Load() {
			r.Header.Del("Cookie")
		}
		if !testserver.AuthState(w, r) {
			t.Error("Лишний вызов")
		}
	}))
	defer server.Close()
	port := server.Listener.Addr().(*net.TCPAddr).Port
	if failure := CheckLocal(t.Context(), port); failure != "" {
		t.Fatal(failure)
	}
	expired.Store(true)
	if failure := CheckLocal(t.Context(), port); failure != "" || logins.Load() != 2 {
		t.Fatal(failure, logins.Load())
	}
	_, failure := Request(t.Context(), port, "POST", "/api/action", []byte("{}"), "application/json")
	if failure != "access" {
		t.Fatal(failure)
	}
	if writes.Load() != 1 {
		t.Fatal(writes.Load())
	}
}

// Краткая занятость сервера дольше двух секунд раньше прерывала активную
// сессию, хотя до конца фоновой проверки оставалось ещё несколько секунд.
func TestLocalAuthenticatedProbeWaitsForBusyServer(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-r.Context().Done():
			return
		case <-time.After(2200 * time.Millisecond):
			w.Header().Set("X-GrigDesk-Api", "0.1")
			testserver.AuthState(w, r)
		}
	}))
	defer server.Close()

	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	cookie := &http.Cookie{Name: "grigdesk_sid", Value: "test"}
	if reason := investigate(ctx, server.URL, cookie); reason != "" {
		t.Fatalf("Задержка доступного сервера прервала связь: %s", reason)
	}
}

// Сервер уже подтвердил HTTP-статус, но клиент не дождался тела.
// Временная ошибка должна оставить возможность автоматической проверки.
func TestLocalProbeInterruptedBodyIsOffline(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Length", "200")
		w.Header().Set("X-GrigDesk-Api", "0.1")
		fmt.Fprint(w, "{")
	}))
	defer server.Close()

	if reason := investigate(t.Context(), server.URL, nil); reason != "offline" {
		t.Fatalf("Обрыв ответа определён как %q", reason)
	}
}
