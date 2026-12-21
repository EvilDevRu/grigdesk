package docker

import (
	"crypto/sha256"
	"crypto/tls"
	"encoding/hex"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"golang.org/x/net/websocket"

	"grigdesk.local/tools/client/core/platform/transport"
)

// У прямого подключения нет локального ключа окна. Временный сервер
// требует сертификат устройства для HTTP, журнала и терминала.
func remoteHandler(t *testing.T) http.Handler {
	t.Helper()

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.TLS == nil || len(r.TLS.PeerCertificates) == 0 || r.Header.Get("Cookie") != "" ||
			r.Header.Get("X-GrigDesk-Window-Key") != "" {
			t.Error("Неверное подключение устройства")
			w.WriteHeader(http.StatusForbidden)
			return
		}

		w.Header().Set("X-GrigDesk-Api", "0.1")
		switch r.URL.Path {
		case "/api/plugins":
			io.WriteString(w, `{"plugins":[{"id":"docker","enabled":true,"system":true}]}`)
		case "/api/docker/overview":
			io.WriteString(w, `{"containers":[],"images":[],"volumes":[],"networks":[]}`)
		case "/api/docker/logs", "/api/docker/exec":
			if r.URL.Query().Get("id") != sampleID || r.Header.Get("Origin") != "https://"+r.Host {
				t.Error("Неверная цель WebSocket", r.URL)
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			websocket.Handler(func(ws *websocket.Conn) {
				ws.SetDeadline(time.Now().Add(4 * time.Second))
				if r.URL.Path == "/api/docker/logs" {
					websocket.Message.Send(ws, `{"t":"log","lines":[{"stream":"stdout","text":"ready\n"}]}`)
					websocket.Message.Send(ws, `{"t":"end"}`)
					return
				}
				websocket.Message.Send(ws, []byte("shell"))
			}).ServeHTTP(w, r)
		default:
			t.Error("Лишний запрос", r.URL)
			w.WriteHeader(http.StatusNotFound)
		}
	})
}

// Отрицательный номер принадлежит только выбранной машине. После отзыва
// подключения старый идентификатор не создаёт поток или локальный пример.
func TestRemoteDocker(t *testing.T) {
	server := httptest.NewUnstartedServer(remoteHandler(t))
	server.TLS = &tls.Config{
		ClientAuth: tls.RequireAnyClientCert,
		MinVersion: tls.VersionTLS13,
	}
	server.StartTLS()
	defer server.Close()

	const machine = -3
	pin := sha256.Sum256(server.Certificate().Raw)
	peer := transport.Server{
		Host: "127.0.0.1",
		Port: server.Listener.Addr().(*net.TCPAddr).Port,
		Pin:  hex.EncodeToString(pin[:]),
	}
	transport.Select(transport.NewRemote(machine, peer, server.TLS.Certificates[0]))
	defer transport.Select(nil)

	page := Handle(t.Context(), machine, Query{Kind: "list"})
	if page.Error != "" || page.Inventory == nil || len(page.Inventory.Containers) != 0 {
		t.Fatal("Не прочитан обзор подключённого сервера", page)
	}

	query := []byte(`{"module":"docker","kind":"logs","id":"abc123abc123"}`)
	feed := Subscribe(machine, query)
	if feed == nil {
		t.Fatal("Журнал выбранной машины недоступен")
	}
	defer feed.Stop()
	if data := readPacket(t, feed); data.Error != "" || data.End {
		t.Fatal("Ошибка подписки", data)
	}
	if data := readPacket(t, feed); len(data.Lines) != 1 || data.Lines[0].Text != "ready" {
		t.Fatal("Не получен журнал", data)
	}

	ch := Attach(machine, sampleID)
	if ch == nil {
		t.Fatal("Терминал выбранной машины недоступен")
	}
	defer ch.Stop()
	var buf [32]byte
	if ch.Read(buf[:]) != 0 || ch.Read(buf[:]) != 5 || string(buf[:5]) != "shell" {
		t.Fatal("Не получен вывод терминала")
	}

	transport.Select(nil)
	if Subscribe(machine, query) != nil || Attach(machine, sampleID) != nil {
		t.Fatal("Сохранён доступ к прежнему подключению")
	}
}
