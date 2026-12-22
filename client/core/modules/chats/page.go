package chats

import (
	"context"
	"encoding/json"
	"net/url"
	"strings"
	"time"
	"unicode/utf16"

	"grigdesk.local/tools/client/core/internal/chat"
	"grigdesk.local/tools/client/core/platform/transport"
)

type Query struct {
	PCM       []byte
	Kind      string
	ChatID    string
	Archived  bool
	Search    string
	Cursor    string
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
}

type Summary struct {
	Active   int `json:"active"`
	Archived int `json:"archived"`
	Unread   int `json:"unread"`
}

type Page struct {
	Image         []byte     `json:"image,omitempty"`
	CompactWindow int64      `json:"compactWindow"`
	TurnReady     bool       `json:"turnReady"`
	Summary       *Summary   `json:"summary,omitempty"`
	Chat          *chat.Head `json:"chat,omitempty"`
	TurnID        string     `json:"turnId,omitempty"`
	State         string     `json:"state,omitempty"`
	Details       string     `json:"details,omitempty"`
	Rows          any        `json:"rows"`
	Cursor        string     `json:"cursor"`
	Error         string     `json:"error,omitempty"`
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
		if !chat.ValidID(q.ChatID) || len(q.Cursor) > 768 {
			return ""
		}

		args.Set("window", "1")
		if q.Cursor != "" {
			args.Set("before", q.Cursor)
		}
		return "/api/chat/store/chat/" + q.ChatID + "?" + args.Encode()
	}
	return ""
}

// Проверяем номер протокола и направление курсора до замены модели списка.
// Из ответа уходят в окно только подписи, короткое превью и признаки карточки.
func decodeList(data []byte, q Query) Page {
	var result struct {
		Summary               *Summary
		ServerHistoryProtocol int
		TurnProtocol          int
		WorkdirProtocol       int
		CompactWindow         int64
		ListProtocol          int
		HistoryWindowProtocol int
		Sessions              []chat.Head
		Archived              []chat.Head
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

	rows := result.Sessions
	if q.Archived {
		rows = result.Archived
	}
	if len(rows) > 40 {
		return Page{Error: "invalid"}
	}

	for i, head := range rows {
		if !chat.ValidID(head.ID) {
			return Page{Error: "invalid"}
		}
		if head.Snippet != "" {
			rows[i].Preview = head.Snippet
		}
	}
	return Page{
		Rows:          rows,
		Cursor:        result.Page.NextCursor,
		Summary:       result.Summary,
		CompactWindow: result.CompactWindow,
		TurnReady:     result.ServerHistoryProtocol == 1 && result.TurnProtocol == 1 && result.WorkdirProtocol == 1,
	}
}

// Окно истории принадлежит только запрошенному разговору. Не переносим в модель
// вложения, системные поля, команды и другие части полного серверного ответа.
func decodeHistory(data []byte, q Query) Page {
	var result struct {
		Chat struct {
			chat.Head
			SessionID string
			Messages  []chat.Message
		}
		Window *struct {
			Offset   int
			End      int
			Total    int
			Before   string
			HasOlder bool
		}
	}

	if json.Unmarshal(data, &result) != nil {
		return Page{Error: "invalid"}
	}

	w := result.Window
	rows := result.Chat.Messages
	if result.Chat.ID != q.ChatID || rows == nil || len(rows) > 40 || w == nil ||
		w.Offset < 0 || w.End < w.Offset || w.Total < w.End || w.End-w.Offset != len(rows) ||
		w.HasOlder != (w.Offset > 0) || w.HasOlder != (w.Before != "") || len(w.Before) > 768 ||
		(w.HasOlder && (w.Before == q.Cursor || len(rows) == 0)) {
		return Page{Error: "invalid"}
	}
	head := result.Chat.Head
	head.HasSession = result.Chat.SessionID != ""
	head.Project = head.Workdir.ProjectID
	return historyPage(head, rows, w.Before)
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

// Timeout задаёт отдельные сроки для длительных операций с памятью и голосом.
// Остальные действия ограничены обычным временем загрузки страницы.
func Timeout(q Query) time.Duration {
	switch q.Kind {
	case "compact":
		return 5 * time.Minute
	case "transcribe":
		return 125 * time.Second
	default:
		return 15 * time.Second
	}
}

// Нулевой порт всегда означает изолированный пример. Сбой реального сеанса
// не переключает пользователя на вымышленные чаты.
func Handle(ctx context.Context, port int, q Query) Page {
	switch q.Kind {
	case "image":
		return fetchImage(ctx, port, q)
	case "transcribe":
		return transcribe(ctx, port, q.PCM)
	case "compact", "forget", "new", "pin", "archive", "workspace", "rename",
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

	data, failure := transport.Get(ctx, port, path)
	if failure != "" {
		return Page{Error: failure}
	}
	if q.Kind == "list" {
		return decodeList(data, q)
	}
	return decodeHistory(data, q)
}
