//go:build linux && !android

package ssh

import (
	"bytes"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"golang.org/x/net/websocket"

	"grigdesk.local/tools/client/core/internal/testserver"
	"grigdesk.local/tools/client/core/platform/terminal"
)

// Временный сервер повторяет обмен ключа окна и проверяет происхождение
// всех записей и WebSocket. Рабочие cookie и каталоги не используются.
func serve(t *testing.T, handler http.HandlerFunc) int {
	t.Helper()
	testserver.Prepare(t)
	local := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-GrigDesk-Api", "0.1")
		if testserver.AuthState(w, r) {
			return
		}
		key := r.Header.Get("X-GrigDesk-Window-Key")
		if r.Method == "POST" && r.URL.RequestURI() == "/api/auth/window-session?short=1" &&
			key == testserver.Key && r.Header.Get("Cookie") == "" {
			w.Header().Set("Set-Cookie", "grigdesk_sid=demo; Path=/; HttpOnly; SameSite=Lax; Max-Age=600")
			return
		}
		if key != "" || r.Header.Get("Cookie") != "grigdesk_sid=demo" {
			t.Error("Неверная сессия окна")
			w.WriteHeader(403)
			return
		}
		if r.Method != "GET" || r.Header.Get("Upgrade") != "" {
			if r.Header.Get("Origin") != "http://"+r.Host {
				t.Error("Неверный источник", r.Header.Get("Origin"))
				w.WriteHeader(403)
				return
			}
		}
		handler(w, r)
	}))
	t.Cleanup(local.Close)
	return local.Listener.Addr().(*net.TCPAddr).Port
}

// Вход, доверие ключу и управление сессией используют разные запросы.
// Проверяем данные на проводе, включая сохранение пробелов в пароле.
func TestSessionProtocol(t *testing.T) {
	const fake = " строка ☀ "
	ex := newExample()
	p := ex.Profiles[1]
	s := *ex.open(p).Session
	check := ex.probe(p)
	challenge := "/api/ssh/host-key/" + check.Challenge
	port := serve(t, func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		out := json.NewEncoder(w)
		method := r.Method + " " + r.URL.RequestURI()
		if method == "POST "+profiles+"/"+p.ID+"/sessions" {
			if r.Header.Get("Content-Type") != "application/octet-stream" || string(body) != fake {
				t.Error("Пароль должен передаваться как двоичные данные")
			}
			out.Encode(Reply{Session: &s})
			return
		}
		if bytes.Contains(body, []byte(fake)) || r.Method != "GET" && r.Header.Get("Content-Type") != jsonType {
			t.Error("Лишние реквизиты или неверный тип запроса")
		}
		switch method {
		case "GET " + profiles:
			out.Encode(map[string]any{"connections": []Profile{p}})
		case "GET " + sessions:
			io.WriteString(w, `{"sessions":[]}`)
		case "POST " + profiles + "/" + p.ID + "/host-key/probe":
			out.Encode(check)
		case "POST " + challenge:
			if string(body) != `{"decision":"trust"}` {
				t.Error("Решение о доверии не совпало")
			}
			out.Encode(map[string]any{"ok": true, "hostKey": check.Current})
		case "PUT " + sessions + "/" + s.ID + "/agent-access":
			if string(body) != `{"allowed":true}` && string(body) != `{"allowed":false}` {
				t.Error("Ожидалось только явное решение о доступе")
			}
			updated := s
			updated.Allowed = new(string(body) == `{"allowed":true}`)
			updated.Generation++
			out.Encode(updated)
		case "DELETE " + sessions + "/" + s.ID:
			io.WriteString(w, `{"ok":true}`)
		default:
			t.Error(method)
			w.WriteHeader(404)
		}
	})

	ctx := t.Context()
	d := Handle(ctx, port, Query{Kind: "list"})
	if d.Directory == nil || len(d.Directory.Profiles) != 1 || d.Directory.Profiles[0] != p {
		t.Fatal(d)
	}
	probe := Handle(ctx, port, Query{Kind: "probe", Profile: p})
	if probe.Check == nil || *probe.Check != check {
		t.Fatal(probe)
	}
	trust := Handle(ctx, port, Query{Kind: "trust", Profile: p, Check: check})
	if trust.Check == nil || trust.Check.Status != "trusted" {
		t.Fatal(trust)
	}
	secret := []byte(fake)
	q := Query{Kind: "open", Profile: p, Check: *trust.Check}
	opened := Open(ctx, port, q, secret)
	if opened.Session == nil || opened.Session.ID != s.ID || !bytes.Equal(secret, make([]byte, len(fake))) {
		t.Fatal("Потерян ответ входа или не очищен пароль", opened.Error)
	}
	q.Profile.User = "other"
	if reply := Open(ctx, port, q, []byte(fake)); reply.Error != "sshProfileChanged" {
		t.Fatal(reply)
	}

	for _, kind := range []string{"grant", "revoke"} {
		reply := Handle(ctx, port, Query{Kind: kind, ID: s.ID})

		if reply.Session == nil || reply.Session.ID != s.ID || *reply.Session.Allowed != (kind == "grant") {
			t.Fatal(kind, reply)
		}
	}

	if reply := Handle(ctx, port, Query{Kind: "close", ID: s.ID}); reply.Error != "" {
		t.Fatal(reply)
	}
}

// Состояние тумблера подтверждает ответ именно по запрошенной сессии.
// Нельзя принять чужой ответ, пропущенный флаг или противоположное решение.
func TestAccessReply(t *testing.T) {
	s := newExample().Sessions[0]
	port := serve(t, func(w http.ResponseWriter, r *http.Request) {
		updated := s

		switch r.URL.Path {
		case sessions + "/other/agent-access":
			updated.Allowed = new(true)
		case sessions + "/missing/agent-access":
			updated.ID = "missing"
			updated.Allowed = nil
		case sessions + "/enabled/agent-access":
			updated.ID = "enabled"
			updated.Allowed = new(true)
		}

		json.NewEncoder(w).Encode(updated)
	})

	for _, q := range []Query{
		{Kind: "grant", ID: "other"},
		{Kind: "grant", ID: "missing"},
		{Kind: "grant", ID: s.ID},
		{Kind: "revoke", ID: "enabled"},
	} {
		if result := Handle(t.Context(), port, q); result.Error != "expired" || result.Session != nil {
			t.Fatal(q, result)
		}
	}
}

// Режим выбирают только после выдачи допуска. Ответ прежнего сервера,
// чужое поколение или отказ не должны включать второй переключатель.
func TestApprovalMode(t *testing.T) {
	s := newExample().Sessions[0]
	s.Allowed = new(true)
	s.Generation = 2
	port := serve(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "PUT" || r.URL.Path != sessions+"/"+s.ID+"/agent-access" {
			t.Error("Неверный адрес изменения допуска", r.Method, r.URL)
		}

		body, _ := io.ReadAll(r.Body)
		updated := s
		updated.AutoApprove = new(true)
		switch string(body) {
		case `{"allowed":true,"autoApprove":true,"expectedGeneration":2}`:
			updated.Generation = 3
		case `{"allowed":true,"autoApprove":false,"expectedGeneration":3}`:
			updated.Generation = 4
			updated.AutoApprove = new(false)
		case `{"allowed":true,"autoApprove":true,"expectedGeneration":4}`:
			updated.Generation = 5
			updated.AutoApprove = nil
		case `{"allowed":true,"autoApprove":true,"expectedGeneration":5}`:
			updated.Generation = 5
		case `{"allowed":true,"autoApprove":true,"expectedGeneration":6}`:
			updated.Generation = 7
			updated.AutoApprove = new(false)
		case `{"allowed":true}`:
			updated.Generation = 3
		default:
			t.Error("Неверный состав запроса", string(body))
		}
		json.NewEncoder(w).Encode(updated)
	})

	for _, generation := range []int{2, 3, 4, 5, 6} {
		q := Query{Kind: "approval", ID: s.ID, Generation: generation, AutoApprove: new(generation != 3)}
		reply := Handle(t.Context(), port, q)
		if generation >= 4 {
			if reply.Error != "expired" || reply.Session != nil {
				t.Fatal("Принят неподтверждённый режим", generation, reply)
			}
		} else if reply.Session == nil || !*reply.Session.Allowed ||
			*reply.Session.AutoApprove != *q.AutoApprove {
			t.Fatal("Режим не подтверждён", generation, reply)
		}
	}

	reply := Handle(t.Context(), port, Query{Kind: "grant", ID: s.ID})
	if reply.Error != "expired" || reply.Session != nil {
		t.Fatal("Обычная выдача допуска включила автоматический режим", reply)
	}
}

// Проверяем двусторонний канал со служебным JSON и бинарным выводом.
// Закрытие вида прерывает незавершённое чтение без удаления сессии.
func TestTerminalStream(t *testing.T) {
	const replay = "\x1b[32mпривет\x1b[0m\r\n"
	messages := make(chan terminal.Frame, 2)
	closed := make(chan struct{})
	changed := make(chan struct{})
	port := serve(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/events" {
			w.Header().Set("Content-Type", "text/event-stream")
			w.(http.Flusher).Flush()
			select {
			case <-changed:
				io.WriteString(w, "event: ssh-sessions\ndata: {}\n\n")
			case <-r.Context().Done():
			}
			return
		}
		if r.URL.RequestURI() != sessions+"/safe/terminal" || r.Method != "GET" {
			t.Error("Неожиданный запрос", r.Method, r.URL)
			w.WriteHeader(404)
			return
		}
		websocket.Handler(func(socket *websocket.Conn) {
			defer close(closed)
			socket.SetDeadline(time.Now().Add(5 * time.Second))
			if err := websocket.Message.Send(socket, []byte(replay)); err != nil {
				t.Error(err)
				return
			}
			for {
				var f terminal.Frame
				if err := websocket.JSON.Receive(socket, &f); err != nil {
					return
				}
				messages <- f
			}
		}).ServeHTTP(w, r)
	})
	channel := NewChannel(port, "safe")
	defer channel.Stop()
	buf := make([]byte, 5)
	if channel.Input("late") || channel.Read(buf) != 0 {
		t.Fatal("Ожидалось открытие канала")
	}
	var output []byte
	for len(output) < len(replay) {
		n := channel.Read(buf)
		if n <= 0 {
			t.Fatal("Прервано воспроизведение")
		}
		output = append(output, buf[:n]...)
	}
	if string(output) != replay || !channel.Resize(80, 24) || !channel.Input("pwd\r") {
		t.Fatal("Терминал потерял данные")
	}

	expect := []terminal.Frame{{Type: "resize", Cols: 80, Rows: 24}, {Type: "in", Data: "pwd\r"}}
	for _, want := range expect {
		select {
		case got := <-messages:
			if got != want {
				t.Fatalf("Получено %v, ожидалось %v", got, want)
			}
		case <-time.After(3 * time.Second):
			t.Fatal("Не пришло сообщение терминала")
		}
	}

	close(changed)
	if n := channel.Read(buf); n != -2 {
		t.Fatal("Потеряно изменение сессии", n)
	}
	reading := make(chan int, 1)
	go func() {
		reading <- channel.Read(buf)
	}()
	channel.Stop()
	select {
	case n := <-reading:
		if n != -1 || channel.Input("late") {
			t.Fatal("Остановленный канал принял данные")
		}
	case <-time.After(3 * time.Second):
		t.Fatal("Ожидание ввода не было прервано")
	}
	select {
	case <-closed:
	case <-time.After(3 * time.Second):
		t.Fatal("Сокет не освобождён")
	}
}
