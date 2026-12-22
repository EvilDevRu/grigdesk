//go:build linux && !android

package chats

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"grigdesk.local/tools/client/core/internal/testserver"
)

const activeChat = `{"protocol":1,"active":[
  {"chatKey":"elsewhere","runId":"other-run","steps":[{"text":"private"}]},
  {"chatKey":"room","turnId":"turn-123","runId":"current-run","steps":[{"text":"private"}],
   "inTurn":{"available":true,"runId":"current-run"}}],"queued":[{"chatKey":"room"}]}`

// Состояние ограничено выбранной карточкой. Готовность другого запуска,
// сжатие и незнакомый протокол не дают отправить уточнение или файл.
func TestActiveChat(t *testing.T) {
	for _, test := range []struct {
		change string
		value  string
		ready  bool
	}{
		{"", "", true},
		{`"protocol":1`, `"protocol":2`, false},
		{`"available":true`, `"available":false`, false},
		{`"inTurn":`, `"compact":true,"inTurn":`, false},
		{`"runId":"current-run"`, `"runId":"newer-run"`, false},
	} {
		data := strings.Replace(activeChat, test.change, test.value, 1)
		port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
			if path != "/api/chat/active" {
				t.Error(path)
			}
			io.WriteString(w, data)
		})
		page := Handle(t.Context(), port, Query{Kind: "active", ChatID: "room"})
		live := page.Live
		if live == nil || !live.Busy || !live.Queued || live.Ready != test.ready || live.TurnID != "turn-123" {
			t.Fatal(page.Error, live)
		}
		public, _ := json.Marshal(page)
		if strings.Contains(string(public), "private") || strings.Contains(string(public), "elsewhere") {
			t.Fatal(string(public))
		}
		q := Query{Kind: "clarify", ChatID: "room", RunID: "current-run", Files: []string{"missing"}}
		if live.Ready {
			q.RunID = "previous-run"
		}
		if got := Handle(t.Context(), port, q); got.Error != "chatNoteClosed" {
			t.Fatal(got)
		}
	}
}

// Даже при потере HTTP-ответа файл и сообщение уходят ровно один раз.
// Повторное чтение запрашивает квитанцию по тому же ключу, без текста и файла.
func TestClarificationReceipt(t *testing.T) {
	var posts, uploads atomic.Int32
	var messageID atomic.Value
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "GET /api/chat/active":
			io.WriteString(w, activeChat)
		case "POST /api/chat/upload":
			uploads.Add(1)
			io.WriteString(w, `{"file":"stored.png"}`)
		case "POST /api/chat/in-turn":
			posts.Add(1)
			var body struct {
				MessageID   string
				ChatKey     string
				TargetRunID string
				Text        string
				SentAt      int64
				Attachments []struct{ File, Name string }
			}
			if json.NewDecoder(r.Body).Decode(&body) != nil || body.ChatKey != "room" ||
				body.TargetRunID != "current-run" || !inTurnID.MatchString(body.MessageID) ||
				body.Text != "подробности" || body.SentAt <= 0 || len(body.Attachments) != 1 ||
				body.Attachments[0].File != "stored.png" || body.Attachments[0].Name != "sample.png" {
				t.Error(body)
			}
			messageID.Store(body.MessageID)
			w.WriteHeader(http.StatusBadGateway)
		case "GET /api/chat/in-turn":
			id := messageID.Load().(string)
			if r.URL.RawQuery != "chatKey=room&ids="+id {
				t.Error(r.URL.RawQuery)
			}
			fmt.Fprintf(w, `{"messages":{%q:{"chatKey":"room","runId":"current-run",
				"messageId":%q,"state":"forwarded"}}}`, id, id)
		default:
			t.Error(r.Method, r.URL.Path)
		}
	})
	file := url.URL{Scheme: "file", Path: filepath.Join(t.TempDir(), "sample.png")}
	if err := os.WriteFile(file.Path, []byte("fixture"), 0600); err != nil {
		t.Fatal(err)
	}
	q := Query{Kind: "clarify", ChatID: "room", RunID: "current-run", Text: "подробности"}
	q.Files = []string{file.String()}
	page := Handle(t.Context(), port, q)
	if page.State != "checking" || page.MessageID == "" || page.MessageID != messageID.Load() {
		t.Fatal(page)
	}
	check := Query{Kind: "receipt", ChatID: q.ChatID, RunID: q.RunID, MessageID: page.MessageID}
	if result := Handle(t.Context(), port, check); result.State != "forwarded" {
		t.Fatal(result)
	}
	check.RunID = "another-run"
	if other := Handle(t.Context(), port, check); other.State != "checking" {
		t.Fatal(other)
	}
	if posts.Load() != 1 || uploads.Load() != 1 {
		t.Fatal(posts.Load(), uploads.Load())
	}
}

// Ограничения проверяются до первого сетевого запроса. Для квитанций
// недопустимы параметры URL внутри ключа сообщения или чата.
func TestInTurnGuards(t *testing.T) {
	port := testserver.ReadOnly(t, func(_ http.ResponseWriter, path string) {
		t.Error(path)
	})
	for _, query := range []Query{
		{Kind: "active", ChatID: "room?other"},
		{Kind: "clarify", ChatID: "room", RunID: "current-run", Text: "  "},
		{Kind: "clarify", ChatID: "room", RunID: "unknown", Text: "текст"},
		{Kind: "receipt", ChatID: "room", RunID: "current-run", MessageID: "id&ids=other"},
	} {
		if got := Handle(t.Context(), port, query); got.Error != "invalid" {
			t.Fatal(got)
		}
	}
	q := Query{Kind: "clarify", ChatID: "room", RunID: "current-run", Text: strings.Repeat("я", 16385)}
	if got := Handle(t.Context(), port, q); got.Error != "chatNoteTooLong" {
		t.Fatal(got)
	}
}
