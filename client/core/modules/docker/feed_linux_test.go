//go:build linux && !android

package docker

import (
	"net/http"
	"slices"
	"testing"
	"time"

	"golang.org/x/net/websocket"

	"grigdesk.local/tools/client/core/internal/testserver"
	"grigdesk.local/tools/client/core/platform/terminal"
)

// Поднимаем только локальный сервер теста. Проверка cookie находится
// в testserver.Session и действует также до обновления соединения до WebSocket.
func serveSocket(t *testing.T, path string, handle func(*websocket.Conn)) int {
	t.Helper()
	return testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		if r.Method != "GET" || r.URL.RequestURI() != prefix+path || origin != "http://"+r.Host {
			t.Error("Неожиданный поток", r.Method, r.URL, r.Header.Get("Origin"))
			w.WriteHeader(404)
			return
		}
		websocket.Handler(func(ws *websocket.Conn) {
			ws.SetDeadline(time.Now().Add(5 * time.Second))
			handle(ws)
		}).ServeHTTP(w, r)
	})
}

// Старый хвост приходит одним пакетом, конец последней строки может
// оказаться в следующем. Отдельно проверяем stderr и закрытие без перевода строки.
func TestJournal(t *testing.T) {
	port := serveSocket(t, "logs?id=abc123abc123&timestamps=1", func(ws *websocket.Conn) {
		for _, raw := range []string{
			`{"t":"log","lines":[{"stream":"stdout","text":"2026-03-05T05:10:21.123456789Z IN"}]}`,
			`{"t":"log","lines":[{"stream":"stdout","text":"FO started\n2026-03-05T05:10:22Z WARN slow\n"},
             {"stream":"stderr","text":"no stamp"}]}`,
			`{"t":"end"}`,
		} {
			if err := websocket.Message.Send(ws, raw); err != nil {
				t.Error(err)
			}
		}
	})
	feed := Subscribe(port, []byte(`{"module":"docker","kind":"logs","id":"abc123abc123"}`))
	defer feed.Stop()
	for _, step := range []string{"подключение", "начало строки"} {
		if data := readPacket(t, feed); len(data.Lines) != 0 || data.Error != "" || data.End {
			t.Fatal(step, data)
		}
	}
	data := readPacket(t, feed)
	expected := time.Date(2026, 3, 5, 5, 10, 21, 123456789, time.UTC).UnixMilli()
	if len(data.Lines) != 2 || data.Lines[0].At != expected || data.Lines[0].Text != "started" ||
		data.Lines[1].Level != "WARN" {
		t.Fatal(data)
	}
	end := readPacket(t, feed)
	if !end.End || len(end.Lines) != 1 || end.Lines[0].Stream != "stderr" || end.Lines[0].At != 0 {
		t.Fatal(end)
	}
}

// Отображается только срез выбранных контейнеров. Отмена немедленно
// освобождает сокет и блокирующее ожидание очередного сообщения.
func TestWatchAndStop(t *testing.T) {
	closed := make(chan struct{})
	port := serveSocket(t, "stats?interval=4", func(ws *websocket.Conn) {
		defer close(closed)
		var req struct {
			T   string
			IDs []string
		}
		err := websocket.JSON.Receive(ws, &req)
		if err != nil || req.T != "watch" || !slices.Equal(req.IDs, []string{sampleID}) {
			t.Error("Нет подписки", req)
			return
		}
		websocket.Message.Send(ws, `{"t":"stats","at":"2026-03-05T05:10:22.000Z","items":{
            "abc123abc123":{"cpuPercent":43,"memoryUsed":512,"memoryLimit":1024},
            "abc123abc222":{"cpuPercent":55,"memoryUsed":101}}}`)
		websocket.JSON.Receive(ws, &req)
	})
	f := Subscribe(port, []byte(`{"module":"docker","kind":"stats","ids":["abc123abc123"],"interval":4}`))
	defer f.Stop()
	data := readPacket(t, f)
	if len(data.Samples) != 1 || len(data.Samples[0].Items) != 1 ||
		data.Samples[0].Items[sampleID].CPU != 43 {
		t.Fatal(data)
	}
	exited := make(chan struct{})
	go func() {
		defer close(exited)
		f.Next()
	}()
	f.Stop()
	for _, done := range []chan struct{}{exited, closed} {
		select {
		case <-done:
		case <-time.After(2 * time.Second):
			t.Fatal("Отмена оставила открытый поток")
		}
	}
}

// Тот же эмулятор должен получить исходные байты, сервер — кадры
// изменения размера и ввода. Канал Docker не открывает подписку SSH.
func TestExec(t *testing.T) {
	const replay = "\x1b[32mready\x1b[0m\r\n"
	incoming := make(chan terminal.Frame, 2)
	port := serveSocket(t, "exec?id=abc123abc123", func(ws *websocket.Conn) {
		websocket.Message.Send(ws, []byte(replay))
		for range 2 {
			var frame terminal.Frame
			if err := websocket.JSON.Receive(ws, &frame); err != nil {
				t.Error(err)
				return
			}
			incoming <- frame
		}
	})
	channel := Attach(port, sampleID)
	defer channel.Stop()
	buf := make([]byte, 128)
	if channel.Read(buf) != 0 || channel.Read(buf) != len(replay) || string(buf[:len(replay)]) != replay {
		t.Fatal("Вывод терминала изменился")
	}
	if !channel.Resize(80, 24) || !channel.Input("pwd\r") {
		t.Fatal("Ввод не принят")
	}
	for _, want := range []terminal.Frame{{
		Type: "resize",
		Cols: 80,
		Rows: 24,
	}, {
		Type: "in",
		Data: "pwd\r",
	}} {
		select {
		case got := <-incoming:
			if want != got {
				t.Fatal(got)
			}
		case <-time.After(3 * time.Second):
			t.Fatal("Сервер не получил кадр")
		}
	}
}
