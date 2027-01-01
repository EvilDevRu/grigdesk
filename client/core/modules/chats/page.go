package chats

import (
	"context"
	"encoding/json"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode/utf16"

	"grigdesk.local/tools/client/core/internal/chat"
	"grigdesk.local/tools/client/core/internal/directory"
	"grigdesk.local/tools/client/core/platform/transport"
)

type Query struct {
	RouteProfile string
	SlashCommand string
	UserCommand  string

	// Протоколы хода, истории и проверки параметров из списка текущего подключения.
	ListTurnReady    bool
	ListOptionsReady bool

	// Выбор при создании применяется только к ещё пустому чату без сессии.
	DraftOptions bool

	Resume    bool
	PCM       []byte
	Kind      string
	ChatID    string
	Archived  bool
	Search    string
	Cursor    string
	Limit     int
	Project   string
	Filter    string
	Title     string
	Value     bool
	Text      string
	Revision  int64
	Options   chat.Options
	ResetFrom *chat.ModelRef
	Files     []string
	TurnID    string
	RunID     string
	MessageID string
	RequestID string
	Reply     *RequestReply
	Path      string
	Paths     []string
}

type Summary struct {
	Active   int `json:"active"`
	Archived int `json:"archived"`
	Unread   int `json:"unread"`
}

// Границы считаются по серверным сообщениям, пока соседние блоки ещё не
// объединены для показа. По ним окно восстанавливает глубину после обновления.
type Window struct {
	Offset int    `json:"offset"`
	End    int    `json:"end"`
	Epoch  int64  `json:"historyEpoch"`
	Hash   string `json:"baseHash"`
}

type Page struct {
	Image           []byte         `json:"image,omitempty"`
	PreviewURL      string         `json:"previewUrl,omitempty"`
	CompactWindow   int64          `json:"compactWindow"`
	TurnReady       bool           `json:"turnReady"`
	OptionsReady    bool           `json:"optionsReady,omitempty"`
	InTurnReady     bool           `json:"inTurnReady"`
	FiltersProtocol bool           `json:"filtersProtocol,omitempty"` // сервер подтвердил фильтры списка
	Summary         *Summary       `json:"summary,omitempty"`
	Chat            *chat.Head     `json:"chat,omitempty"`
	Window          *Window        `json:"window,omitempty"`
	TurnID          string         `json:"turnId,omitempty"`
	MessageID       string         `json:"messageId,omitempty"`
	Live            *Activity      `json:"live,omitempty"`
	Turn            *chat.Turn     `json:"turn,omitempty"`
	ChatID          string         `json:"chatId,omitempty"`
	Results         []ResultInfo   `json:"results,omitempty"`
	Result          *ResultContent `json:"result,omitempty"`
	State           string         `json:"state,omitempty"`
	Details         string         `json:"details,omitempty"`
	Rows            any            `json:"rows"`
	Cursor          string         `json:"cursor"`
	Error           string         `json:"error,omitempty"`
}

// Путь выбирает ядро. Даже при ошибке экрана произвольный URL, параметры авторизации
// или метод записи нельзя передать через публичную границу клиента.
func (q Query) path() string {
	args := url.Values{}
	switch q.Kind {
	case "list":
		if len(utf16.Encode([]rune(q.Search))) > 256 || len(q.Cursor) > 128 {
			return ""
		}

		if q.Project != "" {
			if len(q.Project) > 128 {
				return ""
			}
			args.Set("project", q.Project)
		}
		switch q.Filter {
		case "unread", "working", "waiting":
			args.Set(q.Filter, "1")
		case "":
		default:
			return ""
		}
		args.Set("page", "1")
		args.Set("limit", "40")
		args.Set("archived", "0")
		if q.Archived {
			args.Set("archived", "1")
		}
		if q.Search != "" {
			args.Set("q", strings.TrimSpace(q.Search))
		}
		if q.Cursor != "" {
			args.Set("cursor", q.Cursor)
		}
		return "/api/chat/store/list?" + args.Encode()
	case "history":
		if !chat.ValidID(q.ChatID) || len(q.Cursor) > 768 || q.Limit < 0 || q.Limit > 40 {
			return ""
		}

		args.Set("window", "1")
		if q.Limit > 0 {
			args.Set("limit", strconv.Itoa(q.Limit))
		}
		if q.Cursor != "" {
			args.Set("before", q.Cursor)
		}
		return "/api/chat/store/chat/" + q.ChatID + "?" + args.Encode()
	}
	return ""
}

// Только ответ списка содержит фрагмент поиска и отдельное превью реплики.
// Признак черновика веб-версии не передаём в модель окна.
type listHead struct {
	chat.Head
	HasDraft       bool   `json:"hasDraft"`
	MessagePreview string `json:"messagePreview"`
	Snippet        string `json:"snippetSource"`
}

// Проверяем номер протокола и направление курсора до замены модели списка.
// Из ответа уходят в окно только подписи, короткое превью и признаки карточки.
func decodeList(data []byte, q Query) Page {
	var result struct {
		Summary               *Summary
		ServerHistoryProtocol int
		ChatOptionsProtocol   int
		TurnProtocol          int
		InTurnProtocol        int
		WorkdirProtocol       int
		CompactWindow         int64
		ListProtocol          int
		HistoryWindowProtocol int
		FiltersProtocol       int
		Sessions              []listHead
		Archived              []listHead
		Page                  *struct {
			NextCursor string
			HasMore    bool
		}
	}

	if json.Unmarshal(data, &result) != nil || result.ListProtocol != 2 || result.HistoryWindowProtocol != 1 ||
		result.Sessions == nil || result.Archived == nil || result.Page == nil ||
		result.Page.HasMore != (result.Page.NextCursor != "") || len(result.Page.NextCursor) > 128 ||
		(result.Page.HasMore && result.Page.NextCursor == q.Cursor) {
		return Page{Error: "invalid"}
	}

	heads := result.Sessions
	if q.Archived {
		heads = result.Archived
	}
	if len(heads) > 40 {
		return Page{Error: "invalid"}
	}

	rows := make([]chat.Head, len(heads))
	for i, head := range heads {
		if !chat.ValidID(head.ID) {
			return Page{Error: "invalid"}
		}

		rows[i] = head.Head
		switch {
		case head.Snippet != "":
			rows[i].Preview = head.Snippet
		case head.HasDraft:
			// Старый сервер не отделяет реплику от веб-черновика. Оставляем превью пустым.
			rows[i].Preview = head.MessagePreview
		}
	}
	return Page{
		Rows:          rows,
		Cursor:        result.Page.NextCursor,
		Summary:       result.Summary,
		CompactWindow: result.CompactWindow,
		InTurnReady:   result.InTurnProtocol == 1 && result.ServerHistoryProtocol == 1,
		OptionsReady:  result.ChatOptionsProtocol == 1 && result.ServerHistoryProtocol == 1,
		TurnReady: result.ServerHistoryProtocol == 1 && result.TurnProtocol == 1 &&
			result.WorkdirProtocol == 1,
		FiltersProtocol: result.FiltersProtocol == 1,
	}
}

// Окно истории принадлежит только запрошенному разговору. Не переносим в модель
// системные поля и идентификатор сессии. Отдельный каталог действует до её сброса.
func decodeHistory(data []byte, q Query) Page {
	var result struct {
		CommandCatalog *directory.CommandCatalog
		Chat           struct {
			chat.Head
			Purpose         string
			LogicalIdentity string
			SessionID       string
			Messages        []chat.Message
		}
		Window *struct {
			Offset       int
			End          int
			HistoryEpoch int64
			BaseHash     any
			Total        int
			Before       string
			HasOlder     bool
		}
	}

	if json.Unmarshal(data, &result) != nil {
		return Page{Error: "invalid"}
	}

	if q.RouteProfile != "" && (!routeProfile.MatchString(q.RouteProfile) ||
		result.Chat.Purpose != routePurpose ||
		result.Chat.LogicalIdentity != routePurpose+":"+q.RouteProfile ||
		result.Chat.TaskID != nil || result.Chat.Archived) {
		return Page{Error: "routeChatChanged"}
	}

	w := result.Window
	rows := result.Chat.Messages
	if result.Chat.ID != q.ChatID || rows == nil || len(rows) > 40 || w == nil ||
		(q.Limit > 0 && len(rows) > q.Limit) ||
		w.Offset < 0 || w.End < w.Offset || w.Total < w.End || w.End-w.Offset != len(rows) ||
		w.HasOlder != (w.Offset > 0) || w.HasOlder != (w.Before != "") || len(w.Before) > 768 ||
		(w.HasOlder && (w.Before == q.Cursor || len(rows) == 0)) {
		return Page{Error: "invalid"}
	}
	head := result.Chat.Head
	head.HasSession = result.Chat.SessionID != ""
	head.CommandCatalog = nil
	if head.HasSession {
		head.CommandCatalog = result.CommandCatalog
	}
	head.Interrupted = false
	if len(rows) > 0 && w.End == w.Total {
		last := rows[len(rows)-1]
		head.Interrupted = last.InterruptedBy == "server_shutdown" &&
			(last.Role == "assistant" || last.Role == "error")
	}
	head.Project = head.Workdir.ProjectID
	page := historyPage(head, rows, w.Before)
	page.Window = &Window{Offset: w.Offset, End: w.End, Epoch: w.HistoryEpoch}
	// Отпечаток ускоряет только смену метаданных. Без него всегда обновляем строки.
	if hash, ok := w.BaseHash.(string); ok && len(hash) == 64 {
		page.Window.Hash = hash
	}
	return page
}

// Граница окна определяется до группировки соседних реплик одного запуска.
// В строках для чтения нет команд, ссылок вложений и служебных тел ответов.
func historyPage(head chat.Head, messages []chat.Message, cursor string) Page {
	rows := make([]chat.HistoryRow, len(messages))
	for i, message := range messages {
		rows[i] = message.Public()
	}
	return Page{Rows: rows, Cursor: cursor, Chat: &head}
}

// Первая страница списка на старте ждёт общий реестр моделей и проверку файлов чатов.
// При догрузке по курсору каталог уже готов, оставляем обычный срок чтения.
func Timeout(q Query) time.Duration {
	switch q.Kind {
	case "list":
		if q.Cursor == "" {
			return directory.CatalogTimeout
		}
	case "new", "options":
		return directory.CatalogTimeout
	case "compact":
		return 5 * time.Minute
	case "transcribe":
		return 125 * time.Second
	}

	return 15 * time.Second
}

// Нулевой порт всегда означает изолированный пример. Сбой реального сеанса
// не переключает пользователя на вымышленные чаты.
func Handle(ctx context.Context, port int, q Query) Page {
	switch q.Kind {
	case "routeOpen":
		return openRouteChat(ctx, port, q)
	case "waiting":
		return waitingRequests(ctx, port)
	case "reply":
		return replyToRequest(ctx, port, q.RequestID, q.Reply)
	case "image":
		return fetchImage(ctx, port, q)
	case "visualization":
		return fetchVisualization(ctx, port, q)
	case "transcribe":
		return transcribe(ctx, port, q.PCM)
	case "active", "clarify", "receipt":
		return inTurn(ctx, port, q)
	case "results":
		return resultMeta(ctx, port, q)
	case "resultText":
		return resultText(ctx, port, q)
	case "compact", "forget", "new", "pin", "archive", "delete", "workspace", "rename",
		"unread", "options", "send", "poll", "stop":
		return action(ctx, port, q)
	}
	path := q.path()
	if path == "" {
		return Page{Error: "invalid"}
	}
	if port == 0 {
		return demo.page(q)
	}

	if q.Kind == "history" {
		return readHistory(ctx, port, path, q)
	}
	data, failure := transport.Get(ctx, port, path)
	if failure != "" {
		return Page{Error: failure}
	}
	return decodeList(data, q)
}

// Во время очистки сервер временно не выдаёт окно, но сама карточка существует.
// Только подтверждённое отсутствие карточки закрывает удалённый на другом устройстве чат.
func readHistory(ctx context.Context, port int, path string, q Query) Page {
	options := transport.Options{ErrorCodes: map[string]string{"no_chat": "missingChat"}}
	data, failure := transport.Exchange(ctx, port, "GET", path, nil, options)
	if failure == "missingChat" {
		_, reason := transport.Exchange(ctx, port, "GET", "/api/chat/store/head/"+q.ChatID, nil, options)
		if reason != "missingChat" {
			failure = "expired"
		}
	}
	if failure != "" {
		return Page{Error: failure}
	}
	return decodeHistory(data, q)
}
