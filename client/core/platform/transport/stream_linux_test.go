//go:build linux && !android

package transport

import (
	"io"
	"net"
	"net/http"
	"testing"

	"grigdesk.local/tools/client/core/internal/testserver"
)

// На закрытом локальном порту проверка подключения получает отказ TCP.
// Потоковая загрузка и JSON-запрос сообщают об этом как о недоступности сервера.
func TestRequestsReportRefusedPortAsOffline(t *testing.T) {
	testserver.Prepare(t)
	listener, err := net.ListenTCP("tcp4", &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	port := listener.Addr().(*net.TCPAddr).Port
	if err := listener.Close(); err != nil {
		t.Fatal(err)
	}

	ctx := t.Context()
	if reason := CheckLocal(ctx, port); reason != "refused" {
		t.Fatalf("CheckLocal: причина %q, ожидалась %q", reason, "refused")
	}
	if _, reason := Stream(ctx, port, "/api/frame", io.Discard, 1, "image/png"); reason != "offline" {
		t.Errorf("Stream: причина %q, ожидалась %q", reason, "offline")
	}
	if _, reason := Exchange(ctx, port, http.MethodGet, "/api/showcase", nil, Options{}); reason != "offline" {
		t.Errorf("Exchange: причина %q, ожидалась %q", reason, "offline")
	}
}
