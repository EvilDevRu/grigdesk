//go:build linux && !android

package chats

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"grigdesk.local/tools/client/core/catalog"
	"grigdesk.local/tools/client/core/internal/chat"
	"grigdesk.local/tools/client/core/internal/testserver"
)

const sampleModels = `{"providers":[{"id":"test","available":true,
"chatSpeed":{"modes":["standard","fast","ultrafast"]},
"modes":[{"id":"read","label":"read","hint":"read files","labelKey":"core.agentModeReadOnly",
"hintKey":"core.agentModeReadOnlyHint"},{"id":"danger","requiresExplicitSelection":true}],
"models":[{"id":"one","name":"One","aliases":["one-1.0"],"efforts":["high"],
"chatSpeedModes":["standard","fast"]},
{"id":"two","nonChat":true}],"credentials":[{"value":"private"}]}]}`

// Числовая привязка в старом чате должна давать тот же путь, что строковая.
// Ход направляется в рабочую область задачи по полному номеру.
func TestChatPathNumericTask(t *testing.T) {
	for _, task := range []any{float64(100000000014), "100000000014"} {
		head := chat.Head{Options: chat.Options{TaskID: task}}
		want := "/api/tasks/100000000014/chat"
		if got := chatPath(head, "chat"); got != want {
			t.Errorf("Маршрут для %T(%v): получено %q, ожидалось %q", task, task, got, want)
		}
	}
}

// Пока сервер принимает ход, он знает его идентификатор без привязки к чату.
// Опрос остаётся активным, а команда остановки не отправляет POST.
func TestFollowAccepting(t *testing.T) {
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		if path != "/api/chat/turns?ids=turn" {
			t.Error("Неизвестный путь", path)
			w.WriteHeader(http.StatusNotFound)
			return
		}
		io.WriteString(w, `{"turns":{"turn":{"turnId":"turn","state":"accepting"}}}`)
	})
	query := Query{
		ChatID: "chat",
		TurnID: "turn",
	}
	for _, kind := range []string{"poll", "stop"} {
		query.Kind = kind
		page := Handle(t.Context(), port, query)
		if page.State != "accepting" || page.TurnID != "turn" || page.Error != "" || page.Details != "" {
			t.Errorf("%s на стадии приёма: получено %+v, ожидалось accepting без ошибки и подробностей", kind, page)
		}
	}
}

// В каталог попадает только реальное пересечение возможностей.
// Служебные поля учётной записи, нечатовые модели и опасные режимы исключены.
func TestCapabilities(t *testing.T) {
	entries := catalog.Models([]byte(sampleModels))
	body, _ := json.Marshal(entries)
	if len(entries) != 1 || len(entries[0].Speeds) != 2 || len(entries[0].Modes) != 1 ||
		bytes.Contains(body, []byte("private")) {
		t.Fatal(entries)
	}
	mode := entries[0].Modes[0]
	if mode.Hint != "read files" || mode.LabelKey != "core.agentModeReadOnly" ||
		mode.HintKey != "core.agentModeReadOnlyHint" ||
		len(entries[0].Aliases) != 1 || entries[0].Aliases[0] != "one-1.0" {
		t.Fatal(entries)
	}

	options := chat.Options{ModelRef: chat.ModelRef{Provider: "test", Model: "one"}, Mode: "read", Speed: "fast"}
	if !options.SupportedBy(entries) {
		t.Fatal("Недоступен штатный режим")
	}
	options.Mode = "danger"
	if options.SupportedBy(entries) {
		t.Fatal("Неподдерживаемый режим разрешён")
	}
}

type apiFixture struct {
	sync.Mutex
	t      *testing.T
	id     string
	turn   string
	posts  int
	merged bool
	done   bool
}

// Локальный HTTP-сервер принимает только известные маршруты. При запуске хода
// он проверяет, что запись уже подтверждена, а идентификаторы не подменились.
func (f *apiFixture) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.Lock()
	defer f.Unlock()

	w.Header().Set("X-GrigDesk-Api", "0.1")
	if testserver.AuthState(w, r) {
		return
	}
	if r.URL.Path == "/api/auth/window-session" && r.Header.Get("X-GrigDesk-Window-Key") == testserver.Key {
		w.Header().Set("Set-Cookie", "grigdesk_sid=test; Path=/; HttpOnly; SameSite=Lax; Max-Age=600")
		return
	}
	if r.Header.Get("Cookie") != "grigdesk_sid=test" || r.Header.Get("X-GrigDesk-Window-Key") != "" {
		f.t.Error("Неверная сессия")
	}

	var body object
	if r.Method != "GET" && r.Header.Get("Content-Type") == "application/json" {
		if json.NewDecoder(r.Body).Decode(&body) != nil || r.Header.Get("Origin") != "http://"+r.Host {
			f.t.Error("Неверная форма запроса")
		}
	}
	route := r.Method + " " + r.URL.Path
	switch route {
	case "GET /api/providers":
		io.WriteString(w, sampleModels)
	case "PUT /api/chat/store/chat":
		chat := body["chat"].(object)
		f.id = chat["id"].(string)
		if chat["model"] != "one" || chat["mode"] != "read" || chat["workdir"].(object)["repoKey"] != nil {
			f.t.Error(chat)
		}
		io.WriteString(w, `{"ok":true,"written":true}`)
	case "PATCH /api/chat/store/chat/" + f.id:
		if body["patch"].(object)["pinned"] != true || len(body["patch"].(object)) != 1 {
			f.t.Error(body)
		}
		fmt.Fprintf(w, `{"head":{"id":%q,"pinned":true}}`, f.id)
	case "GET /api/chat/store/chat/" + f.id:
		fmt.Fprintf(w, `{"chat":{"id":%q,"model":"one","revision":5,"mode":"read",
			"modelRef":{"model":"one","provider":"test"},"taskId":1234567890123456789,"sessionId":"fixture",
			"messages":[{"role":"assistant","text":"old","steps":[{"kind":"note"}]}]},
			"window":{"offset":0,"end":1,"total":1,"baseHash":"base","prefixHash":"prefix"}}`, f.id)
	case "POST /api/chat/session/reset":
		if body["chatKey"] != f.id || body["modelRef"] == nil {
			f.t.Error(body)
		}
		io.WriteString(w, `{"ok":true,"reset":true}`)
	case "POST /api/tasks/1234567890123456789/compact":
		if body["workspaceKey"] != "sandbox" || body["sessionId"] != "fixture" {
			f.t.Error(body)
		}
		io.WriteString(w, `{"compact":{"kind":"native"}}`)
	case "POST /api/chat/workdir/preview":
		io.WriteString(w, `{"revision":5,"workspaceKey":"sandbox","transfer":"none"}`)
	case "POST /api/chat/upload", "POST /api/chat/transcribe":
		f.media(w, r)
	case "PUT /api/chat/store/chat/window":
		f.persist(w, body)
	case "POST /api/tasks/1234567890123456789/chat":
		if f.turn == "" || f.turn != body["turnId"] || body["workspaceKey"] != "sandbox" ||
			body["sessionId"] != "fixture" || body["chatKey"] != f.id || body["message"] != "test" {
			f.t.Error(body)
		}
		f.posts++
		w.WriteHeader(202)
		fmt.Fprintf(w, `{"accepted":true,"turnId":%q,"state":"started"}`, f.turn)
	case "GET /api/chat/turns":
		state := "running"
		if f.done {
			state = "done"
		}
		fmt.Fprintf(w, `{"turns":{%q:{"chatKey":%q,"state":%q}}}`, f.turn, f.id, state)
	case "GET /api/events":
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprintf(w, "event: chat-step\ndata: {\"chatKey\":%q,\"runId\":\"run\",", f.id)
		io.WriteString(w, "\"step\":{\"k\":\"tool\",\"name\":\"fetch\"}}\n\n")
		io.WriteString(w, "event: chat-step\ndata: {\"chatKey\":\"other\",\"runId\":\"run\",")
		io.WriteString(w, "\"step\":{\"k\":\"text\",\"text\":\"private\"}}\n\n")
	case "GET /api/chat/active":
		fmt.Fprintf(w, `{"active":[{"chatKey":%q,"turnId":%q,"runId":"run"}]}`, f.id, f.turn)
	case "POST /api/chat/stop":
		if body["expected"].(object)["runId"] != "run" {
			f.t.Error(body)
		}
		f.done = true
		io.WriteString(w, `{"ok":true}`)
	case "POST /api/chat/store/reconcile":
		f.merged = true
		io.WriteString(w, `{"heads":[]}`)
	default:
		f.t.Error(route)
		w.WriteHeader(400)
	}
}

// Проверяем, что старая лента не обрезается и вложение оказалось у вопроса.
// Реальный сервер дополнительно сверяет границы под блокировкой.
func (f *apiFixture) persist(w http.ResponseWriter, body object) {
	rows := body["chat"].(object)["messages"].([]any)
	if len(rows) != 2 || rows[0].(object)["steps"] == nil || body["window"].(object)["baseHash"] != "base" {
		f.t.Error(body)
	}
	message := rows[1].(object)
	if message["attachments"].([]any)[0].(object)["name"] != "data.txt" {
		f.t.Error(message)
	}
	f.turn = message["turnId"].(string)
	io.WriteString(w, `{"ok":true,"written":true,"revision":6}`)
}

// Вместо настоящего микрофона отправляем тишину. Проверяем заголовок WAV
// и содержимое отдельного вложения до того, как оно попадёт в сообщение.
func (f *apiFixture) media(w http.ResponseWriter, r *http.Request) {
	file, header, err := r.FormFile("file")
	if err != nil {
		f.t.Error(err)
		return
	}
	defer file.Close()
	raw, _ := io.ReadAll(file)
	if header.Filename == "dictation.wav" {
		if len(raw) != 3244 || !bytes.HasPrefix(raw, []byte("RIFF")) {
			f.t.Error("Неверный формат записи")
		}
		io.WriteString(w, `{"text":"voice"}`)
		return
	}
	if string(raw) != "sample" || header.Filename != "data.txt" {
		f.t.Error("Передан другой файл")
	}
	io.WriteString(w, `{"file":"stored"}`)
}

// Проверка от создания до получения результата и адресной остановки.
// Отказ CAS не должен запускать модель, повторный опрос не дублирует POST.
func TestLocalActions(t *testing.T) {
	testserver.Prepare(t)
	f := &apiFixture{t: t}
	server := httptest.NewServer(f)
	defer server.Close()
	port := server.Listener.Addr().(*net.TCPAddr).Port
	send := func(q Query) Page {
		return Handle(t.Context(), port, q)
	}

	created := send(Query{Kind: "new", Options: chat.Options{
		ModelRef: chat.ModelRef{Provider: "test", Model: "one"},
		Mode:     "read",
		Workdir:  chat.Workdir{Kind: "project", ProjectID: "atlas"},
	}})
	if created.Chat == nil {
		t.Fatal(created)
	}
	id := created.Chat.ID
	for _, kind := range []string{"forget", "compact"} {
		if p := send(Query{Kind: kind, ChatID: id, Revision: 5}); p.Error != "" {
			t.Fatal(p)
		}
	}
	if p := send(Query{Kind: "pin", ChatID: id, Value: true}); p.Chat == nil || !p.Chat.Pinned {
		t.Fatal(p)
	}
	if send(Query{Kind: "send", ChatID: id, Text: "test", Revision: 4}).Error != "expired" {
		t.Fatal("Не проверена версия")
	}
	path := filepath.Join(t.TempDir(), "data.txt")
	if err := os.WriteFile(path, []byte("sample"), 0600); err != nil {
		t.Fatal(err)
	}
	link := url.URL{Scheme: "file", Path: path}
	q := Query{Kind: "send", ChatID: id, Text: "test", Revision: 5, Files: []string{link.String()}}
	result := send(q)
	if result.State != "running" || result.TurnID == "" {
		t.Fatal(result)
	}
	q = Query{Kind: "poll", ChatID: id, TurnID: result.TurnID}
	if send(q).State != "running" {
		t.Fatal("Нет запущенного хода")
	}
	defer progress(port, q, true)
	for range 100 {
		if progress(port, q, false) == "fetch" {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if progress(port, q, false) != "fetch" {
		t.Fatal("Потерян шаг или подмешано чужое событие")
	}
	q.Kind = "stop"
	if p := send(q); p.Error != "" {
		t.Fatal(p)
	}
	q.Kind = "poll"
	if p := send(q); p.State != "done" {
		t.Fatal(p)
	}
	if p := send(Query{Kind: "transcribe", PCM: make([]byte, 3200)}); p.Details != "voice" {
		t.Fatal(p)
	}
	if send(Query{Kind: "pin", ChatID: "../other"}).Error != "invalid" ||
		send(Query{Kind: "send", ChatID: id, Text: strings.Repeat(" ", 15)}).Error != "invalid" {
		t.Fatal("Не отклонены недопустимые параметры")
	}
	f.Lock()
	defer f.Unlock()
	if !f.merged || f.posts != 1 {
		t.Fatal(f.posts, f.merged)
	}
}
