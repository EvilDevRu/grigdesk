package chats

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"grigdesk.local/tools/client/core/platform/events"
)

// Клиент отбрасывает содержимое события, в том числе подложные поля шапки.
// События прогресса не должны превращаться в чтение истории на каждый токен.
func TestChatChanges(t *testing.T) {
	for _, test := range []struct {
		name, data string
		want       change
	}{
		{"chat-store", `{"id":"a","head":{"id":"a","revision":4,"title":"private"}}`,
			change{ID: "a", Revision: 4, History: true}},
		{"chat-store", `{"id":"a","head":{"id":"b","revision":4}}`, change{ID: "a", History: true}},
		{"chat-store", `{"id":"a","gone":true}`, change{ID: "a", History: true, Gone: true}},
		{"chat-store", `{"id":"../a"}`, change{}},
		{"chat-store", `{"id":true}`, change{}},
		{"chat-store-meta", `{"id":"a"}`, change{}},
		{"chat-command-catalog", `{"chatKey":"a","skills":["private"]}`, change{ID: "a", CommandCatalog: true}},
		{"chat-command-catalog", `{"chatKey":"../a"}`, change{}},
		{"chat-question", `{"questions":[{"question":"private"}]}`, change{Requests: true}},
		{"chat-permission", `{"input":{"command":"private"}}`, change{Requests: true}},
		{"ssh-permission", `{"pid":"p2"}`, change{Requests: true}},
		{"chat-permission-done", `{"pid":"p1"}`, change{Requests: true}},
		{"chat-turn-start", `{"chatKey":"a"}`, change{ID: "a", Activity: true, Started: true}},
		{"chat-queued", `{"chatKey":"a"}`, change{ID: "a", Activity: true, Started: true}},
		{"chat-in-turn", `{"chatKey":"a","kind":"ready"}`, change{ID: "a", Activity: true}},
		{"chat-step", `{"chatKey":"a","step":{"text":"private"}}`, change{}},
		{"chat-done", `{"chatKey":"a","runId":"private"}`, change{ID: "a", Activity: true, History: true}},
	} {
		got := changed(events.Event{Name: test.name, Data: []byte(test.data)})
		if got != test.want {
			t.Fatalf("%s: %+v вместо %+v", test.data, got, test.want)
		}
	}
}

// Очередь переживает несколько чтений. При обрыве потока нужна новая
// подписка, а при явной отмене не ждём очередного события сервера.
func TestChatFeed(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	stream := make(chan events.Event, 2)
	ready := make(chan struct{})
	feed := &Feed{ctx: ctx, cancel: cancel, stream: stream, ready: ready}
	close(ready)
	if packet := string(feed.Next()); packet != `{"sync":true}` {
		t.Fatal(packet)
	}
	stream <- events.Event{Name: "chat-permission-done", Data: []byte(`{"pid":"p1"}`)}
	if packet := string(feed.Next()); packet != `{"requests":true}` {
		t.Fatal(packet)
	}
	for _, id := range []string{"a", "b"} {
		stream <- events.Event{Name: "chat-step"}
		stream <- events.Event{Name: "chat-store", Data: []byte(`{"id":"` + id + `","text":"private"}`)}
		var got change
		packet := feed.Next()
		if json.Unmarshal(packet, &got) != nil || got.ID != id || strings.Contains(string(packet), "private") {
			t.Fatal(string(packet))
		}
	}
	close(stream)
	if packet := string(feed.Next()); packet != `{"error":"offline"}` {
		t.Fatal(packet)
	}
	if packet := string(feed.Next()); packet != `{"end":true}` {
		t.Fatal(packet)
	}
}
