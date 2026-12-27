//go:build linux && !android

package application

import (
	"net/http"
	"testing"
	"time"

	"golang.org/x/net/websocket"

	"grigdesk.local/tools/client/core/internal/testserver"
	"grigdesk.local/tools/client/core/platform/terminal"
)

// Проверяем адрес и обмен после входа по ключу окна. Временный сервер
// получает клавиши только после размера и отдаёт ответ как байты PTY.
func TestMachineTerminal(t *testing.T) {
	closed := make(chan struct{})
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.RequestURI() != "/api/terminal" || r.Header.Get("Origin") != "http://"+r.Host {
			t.Error("Неверное назначение терминала", r.URL)
			w.WriteHeader(http.StatusBadRequest)
			return
		}

		websocket.Handler(func(socket *websocket.Conn) {
			defer close(closed)
			socket.SetDeadline(time.Now().Add(5 * time.Second))
			for _, want := range []terminal.Frame{
				{Type: "resize", Cols: 110, Rows: 21},
				{Type: "in", Data: "pwd\r"},
			} {
				var got terminal.Frame
				if err := websocket.JSON.Receive(socket, &got); err != nil || got != want {
					t.Error("Неверный кадр терминала", got, err)
					return
				}
			}

			if err := websocket.Message.Send(socket, []byte("/home/test\r\n")); err != nil {
				t.Error(err)
			}
			var extra terminal.Frame
			if websocket.JSON.Receive(socket, &extra) == nil {
				t.Error("Лишний ввод", extra)
			}
		}).ServeHTTP(w, r)
	})

	if Attach(port, "machine:other") != nil {
		t.Fatal("Постороннее назначение не должно создавать канал")
	}
	ch := Attach(port, "machine:")
	if ch == nil {
		t.Fatal("Не создан канал оболочки")
	}
	defer ch.Stop()
	buf := make([]byte, 256)
	if ch.Read(buf) != 0 || !ch.Resize(110, 21) || !ch.Input("pwd\r") {
		t.Fatal("Ошибка открытия или ввода")
	}
	if n := ch.Read(buf); n <= 0 || string(buf[:n]) != "/home/test\r\n" {
		t.Fatal("Потерян вывод оболочки")
	}

	ch.Stop()
	select {
	case <-closed:
	case <-time.After(2 * time.Second):
		t.Fatal("Осталось активное подключение")
	}
}
