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
	"grigdesk.local/tools/client/core/internal/directory"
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
	t     *testing.T
	id    string
	turn  string
	posts int
	done  bool
}

// Локальный HTTP-сервер принимает только известные маршруты. При запуске хода
// он проверяет, что вопрос пришёл один раз, а идентификаторы не подменились.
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
	if r.Method == "PATCH" && f.id == "" {
		f.id = strings.TrimPrefix(r.URL.Path, "/api/chat/store/chat/")
		patch := body["patch"].(object)
		if body["expectedRevision"] != float64(0) || patch["model"] != "one" ||
			patch["mode"] != "read" || patch["workdir"].(object)["repoKey"] != nil || patch["messages"] != nil {
			f.t.Error(body)
		}
		fmt.Fprintf(w, `{"head":{"id":%q,"revision":5}}`, f.id)
		return
	}
	switch route {
	case "GET /api/providers":
		if r.URL.RawQuery != "wait=1&chatProvider=test" {
			f.t.Error("Выбор модели требует готового каталога", r.URL.RawQuery)
		}
		io.WriteString(w, sampleModels)
	case "GET /api/chat/store/list":
		io.WriteString(w, `{"serverHistoryProtocol":1}`)
	case "PATCH /api/chat/store/chat/" + f.id:
		if _, ok := body["patch"].(object)["archived"]; ok {
			if body["requireIdle"] != true {
				f.t.Error("Не запрошена проверка занятости чата")
			}
			w.WriteHeader(http.StatusConflict)
			io.WriteString(w, `{"error":"chat_busy"}`)
			return
		}
		if body["patch"].(object)["pinned"] != true || len(body["patch"].(object)) != 1 {
			f.t.Error(body)
		}
		fmt.Fprintf(w, `{"head":{"id":%q,"pinned":true}}`, f.id)
	case "GET /api/chat/store/chat/" + f.id:
		fmt.Fprintf(w, `{"serverHistoryProtocol":1,"chat":{"id":%q,"model":"one","revision":5,"mode":"read",
			"modelRef":{"model":"one","provider":"test"},"taskId":1234567890123456789,"sessionId":"fixture",
			"modeSelection":null,
			"messages":[{"role":"assistant","text":"old","steps":[{"kind":"note"}]}]},
			"window":{"offset":0,"end":1,"total":1}}`, f.id)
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
	case "POST /api/tasks/1234567890123456789/chat":
		if _, ok := body["modeSelection"]; ok {
			f.t.Error("Сброшенный маркер режима нельзя посылать в запросе хода")
		}
		f.turn, _ = body["turnId"].(string)
		if body["messages"] != nil || body["attachments"].([]any)[0].(object)["name"] != "data.txt" {
			f.t.Error(body)
		}
		if f.turn == "" || body["workspaceKey"] != "sandbox" ||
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
	default:
		f.t.Error(route)
		w.WriteHeader(400)
	}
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

// Подмену имени или смешивание с продолжением и вложениями отклоняем
// до загрузки файлов и даже до чтения текущего состояния из сети.
func TestInvalidSlashCommand(t *testing.T) {
	for _, q := range []Query{
		{SlashCommand: "/cost", Text: "/costly"},
		{SlashCommand: "/cost", Text: "/other"},
		{SlashCommand: "$skill", Text: "$skill"},
		{SlashCommand: "/cost", Text: "/cost", Files: []string{"file"}},
		{SlashCommand: "/cost", Text: "/cost", Resume: true},
		{UserCommand: "/plan", Text: "/planet задача"},
		{UserCommand: "/plan", Text: "/plan задача", Resume: true},
		{UserCommand: "/plan", Text: "/plan запрос", SlashCommand: "/plan"},
		{UserCommand: "$plan", Text: "$plan запрос"},
	} {
		if got := send(t.Context(), 0, q); got.Error != "invalid" {
			t.Fatal(q, got)
		}
	}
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
	for _, value := range []bool{false, true} {
		p := send(Query{Kind: "archive", ChatID: id, Value: value})
		if p.Error != "chatListBusy" || p.Chat != nil {
			t.Fatal("Потерян отказ занятого чата", p)
		}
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
	// Первый опрос только подписывает на события; снимок хода приходит со следующего.
	current := func(query Query) *chat.Turn {
		for range 100 {
			if turn := progress(port, query, false); turn != nil && turn.Current != nil {
				return turn
			}
			time.Sleep(10 * time.Millisecond)
		}
		return nil
	}
	turn := current(q)
	if turn == nil || turn.Current.Name != "fetch" || len(turn.Rows) != 0 || len(turn.Actions) != 1 ||
		turn.Actions[0].Title != "fetch" || turn.Actions[0].Status != "" {
		t.Fatal("Потерян шаг или подмешано чужое событие")
	}
	// Другая карточка должна сохранить собственную подписку, даже если
	// её ход успел закончиться между двумя опросами первого разговора.
	other := Query{
		Kind:   "poll",
		ChatID: "other",
		TurnID: "another",
	}
	progress(port, other, false)
	progress(port, other, true)
	if progress(port, q, false) == nil {
		t.Fatal("Опрос другого чата сбросил шаг текущего хода")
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
		send(Query{Kind: "send", ChatID: id, Text: strings.Repeat(" ", 15)}).Error != "invalid" ||
		send(Query{Kind: "results", ChatID: id}).Error != "invalid" ||
		send(Query{Kind: "resultText", ChatID: id, Path: "../secret.md"}).Error != "invalid" {
		t.Fatal("Не отклонены недопустимые параметры")
	}
	f.Lock()
	defer f.Unlock()
	if f.posts != 1 {
		t.Fatal(f.posts)
	}
}

// При выборе дополнительной папки проверяем один и тот же путь в preview,
// записи и новом окне истории. Устаревший выбор останавливается после preview.
func TestWorktreeChange(t *testing.T) {
	dir := chat.Workdir{
		Kind:      "project",
		ProjectID: "atlas",
		RepoKey:   "mobile",
		Worktree:  "/demo/mobile поиск",
	}
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "GET" && r.URL.Path == "/api/chat/store/chat/tree" {
			json.NewEncoder(w).Encode(object{
				"serverHistoryProtocol": 1,
				"chat": object{
					"id":       "tree",
					"workdir":  dir,
					"revision": 8,
					"messages": []any{},
				},
				"window": object{},
			})
			return
		}

		var input struct {
			ChatKey              string
			ExpectedRevision     int
			ExpectedWorkspaceKey string
			Workdir              chat.Workdir
			Candidate            struct{ Workdir chat.Workdir }
		}

		if r.Method != "POST" || json.NewDecoder(r.Body).Decode(&input) != nil || input.ChatKey != "tree" {
			t.Error("Неизвестный запрос", r.Method, r.URL)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		switch r.URL.RequestURI() {
		case "/api/chat/workdir/preview":
			if input.Candidate.Workdir != dir {
				t.Error("Подменён путь предпросмотра", input)
			}
			io.WriteString(w, `{"revision":7,"workspaceKey":"checked","transfer":"resume"}`)
		case "/api/chat/workdir/change?window=1":
			if input.ExpectedRevision != 7 || input.ExpectedWorkspaceKey != "checked" || input.Workdir != dir {
				t.Error("Подменены параметры перехода", input)
			}
			io.WriteString(w, `{"ok":true}`)
		default:
			t.Error("Неизвестная операция", r.URL)
			w.WriteHeader(http.StatusBadRequest)
		}
	})

	q := Query{
		Kind:     "workspace",
		ChatID:   "tree",
		Revision: 6,
		Options:  chat.Options{Workdir: dir},
	}
	if result := Handle(t.Context(), port, q); result.Error != "expired" {
		t.Fatal(result)
	}

	q.Revision = 7
	result := Handle(t.Context(), port, q)
	if result.Error != "" || result.Chat == nil || result.Chat.Workdir != dir || result.Chat.Revision != 8 {
		t.Fatal(result)
	}
}

// Параметр передаёт серверу только выбранного исполнителя. До записи
// клиент всё равно проверяет точную модель и доступный режим.
func TestNewChatChecksSelectedProvider(t *testing.T) {
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" || r.URL.Path != "/api/providers" {
			t.Error("Нельзя записывать чат с недоступной моделью", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusBadRequest)
			return
		}

		values := r.URL.Query()
		if values.Get("wait") != "1" || values.Get("chatProvider") != "test&refresh=1" || len(values) != 2 {
			t.Error("Потерян выбранный исполнитель", values)
		}
		io.WriteString(w, sampleModels)
	})

	result := Handle(t.Context(), port, Query{
		Kind:          "new",
		ListTurnReady: true,
		Options: chat.Options{
			ModelRef: chat.ModelRef{
				Provider: "test&refresh=1",
				Model:    "one",
			},
			Mode: "read",
		},
	})
	if result.Error != "noModel" {
		t.Fatal(result)
	}
}

// Без подтверждённого списка сначала узнаём версию протокола истории.
// Отсутствие поддержки останавливает создание до попытки записи.
func TestNewChatBeforeList(t *testing.T) {
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "GET /api/providers":
			io.WriteString(w, sampleModels)
		case "GET /api/chat/store/list":
			if r.URL.Query().Get("limit") != "1" {
				t.Error("Для проверки протокола достаточно одной карточки")
			}
			io.WriteString(w, `{}`)
		default:
			t.Error("Неожиданный запрос", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusBadRequest)
		}
	})

	result := Handle(t.Context(), port, Query{
		Kind: "new",
		Options: chat.Options{
			ModelRef: chat.ModelRef{Provider: "test", Model: "one"},
			Mode:     "read",
		},
	})
	if result.Error != "incompatible" {
		t.Fatal(result)
	}
}

// При создании чата с дополнительной копией сервер получает поля карточки
// и нулевую ревизию. Ленту клиент затем читает из серверного окна.
func TestNewWorktreeChat(t *testing.T) {
	dir := chat.Workdir{
		Kind:      "project",
		ProjectID: "atlas",
		RepoKey:   "mobile",
		Worktree:  "/demo/mobile-quick-open",
	}
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		const prefix = "/api/chat/store/chat/"
		switch r.URL.Path {
		case "/api/providers":
			io.WriteString(w, sampleModels)
			return
		case "/api/chat/store/list":
			io.WriteString(w, `{"serverHistoryProtocol":1}`)
			return
		}

		id, found := strings.CutPrefix(r.URL.Path, prefix)
		if !found || !chat.ValidID(id) {
			t.Error("Неверный адрес", r.URL)
			w.WriteHeader(http.StatusBadRequest)
			return
		}

		switch r.Method {
		case http.MethodPatch:
			var body struct {
				ExpectedRevision *int
				Patch            struct {
					Workdir  chat.Workdir
					Messages json.RawMessage
				}
			}
			if json.NewDecoder(r.Body).Decode(&body) != nil || body.ExpectedRevision == nil ||
				*body.ExpectedRevision != 0 || body.Patch.Workdir != dir || body.Patch.Messages != nil {
				t.Error("Неверная привязка рабочей копии", body)
			}
			fmt.Fprintf(w, `{"head":{"id":%q,"revision":1}}`, id)
		case http.MethodGet:
			json.NewEncoder(w).Encode(object{
				"serverHistoryProtocol": 1,
				"chat": object{
					"id":       id,
					"workdir":  dir,
					"revision": 1,
					"messages": []any{},
				},
				"window": object{},
			})
		default:
			t.Error("Неизвестный метод", r.Method)
			w.WriteHeader(http.StatusBadRequest)
		}
	})

	result := Handle(t.Context(), port, Query{
		Kind: "new",
		Options: chat.Options{
			ModelRef: chat.ModelRef{Provider: "test", Model: "one"},
			Mode:     "read",
			Workdir:  dir,
		},
	})
	if result.Error != "" || result.Chat == nil || result.Chat.Workdir != dir || result.Chat.Revision != 1 {
		t.Fatal(result)
	}
}

// Автоматическое прочтение привязано к показанной ревизии: между показом и
// записью сервер мог принять новый ответ. Отметка «не прочитано» и прочтение
// без известной ревизии идут прежним patch. Конфликт 409 и удалённый чат
// возвращаются как expired, чтобы окно перечитало ленту и заново решило.
func TestReadMarkRevision(t *testing.T) {
	var patches int
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			ExpectedRevision any
			Patch            map[string]any
		}
		if r.Method != "PATCH" || json.NewDecoder(r.Body).Decode(&body) != nil {
			t.Error("Ожидался PATCH карточки", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		patches++
		id := strings.TrimPrefix(r.URL.Path, "/api/chat/store/chat/")
		switch id {
		case "mark":
			if body.ExpectedRevision != float64(7) || body.Patch["unread"] != false || len(body.Patch) != 1 {
				t.Error("Прочтение не связано с показанной ревизией", body)
			}
			io.WriteString(w, `{"head":{"id":"mark","revision":8,"unread":false}}`)
		case "flag":
			if body.ExpectedRevision != nil || body.Patch["unread"] != true {
				t.Error("Отметка «не прочитано» не должна требовать ревизию", body)
			}
			io.WriteString(w, `{"head":{"id":"flag","revision":9,"unread":true}}`)
		case "fresh":
			if body.ExpectedRevision != nil {
				t.Error("Без ревизии запрос остаётся обычным patch", body)
			}
			io.WriteString(w, `{"head":{"id":"fresh","revision":1,"unread":false}}`)
		case "stale":
			if body.ExpectedRevision != float64(3) {
				t.Error(body)
			}
			w.WriteHeader(http.StatusConflict)
			io.WriteString(w, `{"error":"chat_changed"}`)
		case "gone":
			w.WriteHeader(http.StatusNotFound)
			io.WriteString(w, `{"error":"no_chat"}`)
		default:
			t.Error("Неизвестный разговор", id)
			w.WriteHeader(http.StatusBadRequest)
		}
	})
	send := func(q Query) Page {
		return Handle(t.Context(), port, q)
	}

	read := send(Query{Kind: "unread", ChatID: "mark", Value: false, Revision: 7})
	if read.Error != "" || read.Chat == nil || read.Chat.Unread || read.Chat.Revision != 8 {
		t.Fatal(read)
	}
	flag := send(Query{Kind: "unread", ChatID: "flag", Value: true, Revision: 9})
	if flag.Error != "" || flag.Chat == nil || !flag.Chat.Unread || flag.Chat.Revision != 9 {
		t.Fatal(flag)
	}
	fresh := send(Query{Kind: "unread", ChatID: "fresh", Value: false})
	if fresh.Error != "" || fresh.Chat == nil || fresh.Chat.Revision != 1 {
		t.Fatal(fresh)
	}
	for _, id := range []string{"stale", "gone"} {
		if page := send(Query{Kind: "unread", ChatID: id, Value: false, Revision: 3}); page.Error != "expired" {
			t.Fatalf("%s: получено %+v, ожидался expired", id, page)
		}
	}
	if patches != 5 {
		t.Fatal("Лишние запросы", patches)
	}
}

// Обсуждение — обычный чат с полным адресом доски. Совпадающий номер не
// выбирает рабочую копию запуска, а ответ другого владельца не открываем.
func TestNewBoardDiscussion(t *testing.T) {
	task := directory.BoardTask{
		ID:         "42",
		Source:     "alpha@" + strings.Repeat("a", 64),
		Generation: new(int64),
	}
	query := Query{
		Kind:          "new",
		Title:         "Задача с доски",
		ListTurnReady: true,
		Options: chat.Options{
			ModelRef:  chat.ModelRef{Provider: "test", Model: "one"},
			Mode:      "read",
			Workdir:   chat.Workdir{Kind: "project", ProjectID: "atlas"},
			BoardTask: &task,
		},
	}

	for _, mode := range []string{"same", "other", "missing"} {
		t.Run(mode, func(t *testing.T) {
			port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/api/providers" {
					io.WriteString(w, sampleModels)
					return
				}
				id, ok := strings.CutPrefix(r.URL.Path, "/api/chat/store/chat/")
				if !ok || !chat.ValidID(id) || r.Method != http.MethodPatch {
					t.Error("Лишний запрос", r.Method, r.URL.Path)
					w.WriteHeader(http.StatusBadRequest)
					return
				}
				var body struct {
					Patch struct {
						BoardTask *directory.BoardTask
						TaskID    any
						Workdir   chat.Workdir
						Messages  json.RawMessage
					}
				}
				if json.NewDecoder(r.Body).Decode(&body) != nil || !task.Matches(body.Patch.BoardTask) ||
					body.Patch.TaskID != nil || body.Patch.Workdir != query.Options.Workdir ||
					body.Patch.Messages != nil {
					t.Error("Неверная привязка обсуждения", body)
				}
				head := chat.Head{ID: id, Revision: 1, Updated: 100, Options: query.Options}
				switch mode {
				case "other":
					other := task
					other.Source = "alpha@" + strings.Repeat("b", 64)
					head.BoardTask = &other
				case "missing":
					head.BoardTask = nil
				}
				json.NewEncoder(w).Encode(object{"head": head})
			})
			result := Handle(t.Context(), port, query)
			if mode != "same" {
				if result.Error != "incompatible" || result.Chat != nil {
					t.Fatal(result)
				}
				return
			}
			if result.Error != "" || result.Chat == nil || !task.Matches(result.Chat.BoardTask) ||
				chatPath(*result.Chat, "chat") != "/api/chat" {
				t.Fatal(result)
			}
		})
	}
	query.Options.TaskID = "42"
	if result := Handle(t.Context(), 0, query); result.Error != "invalid" {
		t.Fatal(result)
	}
	query.Options.TaskID = nil
	task.Source = "alpha"
	if result := Handle(t.Context(), 0, query); result.Error != "invalid" {
		t.Fatal(result)
	}
}

// Тишина в одной части записи не мешает разобрать следующие. Некорректный
// ответ сервера должен остановить последовательность, чтобы текст не потерялся.
func TestDictationPart(t *testing.T) {
	for _, sample := range []struct {
		body string
		want string
		fail string
	}{
		{body: `{"text":"  готово "}`, want: "готово"},
		{body: `{"text":""}`},
		{body: `{}`, fail: "speechUnavailable"},
		{body: `{"text":null}`, fail: "speechUnavailable"},
	} {
		t.Run(sample.body, func(t *testing.T) {
			port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
				io.WriteString(w, sample.body)
			})
			page := transcribe(t.Context(), port, make([]byte, 3200))
			if page.Details != sample.want || page.Error != sample.fail {
				t.Errorf("Текст %q, ошибка %q", page.Details, page.Error)
			}
		})
	}
}

// После удаления модели диктовка ведёт к настройкам речи. Для других ошибок
// пользователь получает общее сообщение без технических подробностей ответа.
func TestDictationModelMissing(t *testing.T) {
	for code, want := range map[string]string{
		"speech_model_missing": "speechModelMissing",
		"unknown":              "speechUnavailable",
	} {
		t.Run(code, func(t *testing.T) {
			port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
				if r.Method != "POST" || r.URL.Path != "/api/chat/transcribe" {
					t.Errorf("Неожиданный запрос %s %s", r.Method, r.URL.Path)
				}
				w.WriteHeader(http.StatusConflict)
				io.WriteString(w, `{"error":"`+code+`","message":"HIDDEN"}`)
			})
			if p := transcribe(t.Context(), port, make([]byte, 3200)); p.Error != want {
				t.Errorf("Получено %q, ожидалось %q", p.Error, want)
			}
		})
	}
}
