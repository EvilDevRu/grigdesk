package chats

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"strings"
	"time"

	"grigdesk.local/tools/client/core/catalog"
	"grigdesk.local/tools/client/core/internal/chat"
	"grigdesk.local/tools/client/core/internal/directory"
	"grigdesk.local/tools/client/core/platform/transport"
)

type object = map[string]any

func randomID() string {
	var b [16]byte
	rand.Read(b[:])
	return hex.EncodeToString(b[:])
}

// Транспорт получает маршрут только из обработчиков Go. Заголовок сессии формируется
// внутри request, а серверные диагностические объекты не возвращаются наружу.
func write(ctx context.Context, port int, method, path string, body object, out any) string {
	data, err := json.Marshal(body)
	if err != nil {
		return "invalid"
	}
	raw, failure := transport.Request(ctx, port, method, path, data, "application/json")
	if failure != "" {
		return failure
	}
	if out != nil && json.Unmarshal(raw, out) != nil {
		return "invalid"
	}
	return ""
}

// Идентификатор нового чата и поля PATCH формируются здесь. Клиент не может
// произвольно перезаписывать реплики через действие карточки или подменять путь.
func action(ctx context.Context, port int, q Query) Page {
	if q.Kind == "new" {
		q.ChatID = randomID()
	}
	if !chat.ValidID(q.ChatID) || len(q.Title) > 1024 ||
		(q.Kind == "send" && !q.draft().Valid()) {
		return Page{Error: "invalid"}
	}
	if q.Kind == "poll" || q.Kind == "stop" {
		if port == 0 || !chat.ValidID(q.TurnID) {
			return Page{Error: "invalid"}
		}
		return follow(ctx, port, q)
	}
	if port == 0 {
		return demo.edit(q)
	}

	patch := object{}
	switch q.Kind {
	case "compact", "forget":
		return memory(ctx, port, q)
	case "send":
		return send(ctx, port, q)
	case "new", "options":
		return edit(ctx, port, q)
	case "workspace":
		return changeWorkspace(ctx, port, q)
	case "rename":
		patch["title"] = strings.TrimSpace(q.Title)
	case "pin":
		patch["pinned"] = q.Value
	case "unread":
		patch["unread"] = q.Value
	case "archive":
		patch["archived"] = q.Value
		patch["closedAt"] = nil
		if q.Value {
			patch["closedAt"] = time.Now().UnixMilli()
		}
	default:
		return Page{Error: "invalid"}
	}

	var result struct{ Head chat.Head }
	path := "/api/chat/store/chat/" + q.ChatID
	if err := write(ctx, port, "PATCH", path, object{"patch": patch}, &result); err != "" {
		return Page{Error: err}
	}
	if result.Head.ID != q.ChatID {
		return Page{Error: "invalid"}
	}
	return Page{Chat: &result.Head}
}

// Только новый чат записывается целиком. Для остальных обязательны исходное окно,
// версия и подтверждение сохранения. Папка уже созданного чата меняется отдельно.
func edit(ctx context.Context, port int, q Query) Page {
	raw, err := transport.Get(ctx, port, "/api/providers")
	if err != "" {
		return Page{Error: err}
	}
	if !q.Options.SupportedBy(catalog.Models(raw)) {
		return Page{Error: "noModel"}
	}

	if q.Kind == "new" {
		s := snapshot{Chat: candidate(q.Options)}
		s.Chat["id"] = q.ChatID
		s.Chat["title"] = strings.TrimSpace(q.Title)
		s.Chat["messages"] = []chat.Message{}
		s.Chat["createdAt"] = time.Now().UnixMilli()
		return saveOptions(ctx, port, q, s)
	}

	s, head, failure := current(ctx, port, q)
	if failure != "" {
		return Page{Error: failure}
	}
	if head.ModelRef.Provider == q.Options.ModelRef.Provider {
		return saveOptions(ctx, port, q, s)
	}
	if q.ResetFrom == nil || *q.ResetFrom != head.ModelRef {
		return Page{Error: "expired"}
	}
	return switchProvider(ctx, port, q, head)
}

// Сброс меняет ревизию и содержимое окна. Старое окно вернуло бы память обратно.
// При посторонней записи после сброса оставляем новую ревизию нетронутой.
func switchProvider(ctx context.Context, port int, q Query, head chat.Head) Page {
	body := object{"chatKey": q.ChatID, "modelRef": head.ModelRef}
	if err := resetSession(ctx, port, body); err != "" {
		return Page{Error: err}
	}

	q.Revision++
	s, fresh, failure := current(ctx, port, q)
	if failure != "" || fresh.HasSession || fresh.ModelRef != head.ModelRef {
		return Page{Error: "modelAfterReset"}
	}

	page := saveOptions(ctx, port, q, s)
	if page.Error != "" {
		return Page{Error: "modelAfterReset"}
	}
	return page
}

// Помимо квитанции клиенту нужна новая ревизия для следующего быстрого изменения.
// Не выдаём за результат выбора модель, которую успело поменять другое окно.
func saveOptions(ctx context.Context, port int, q Query, s snapshot) Page {
	setOptions(s.Chat, q.Options)
	receipt, err := save(ctx, port, s, time.Now().UnixMilli())
	if err != "" {
		return Page{Error: err}
	}
	if err := receipt.Check(); err != "" {
		return Page{Error: err}
	}
	page := Handle(ctx, port, Query{Kind: "history", ChatID: q.ChatID})
	if q.Kind == "options" && page.Chat != nil && (page.Chat.ModelRef != q.Options.ModelRef ||
		page.Chat.Mode != q.Options.Mode || page.Chat.Effort != q.Options.Effort ||
		page.Chat.Speed != q.Options.Speed || !page.Chat.CanEdit(q.Revision+1)) {
		return Page{Error: "expired"}
	}
	return page
}

// После проверки адресата строим один из двух маршрутов для хода или сжатия.
// Вызовы с привязкой к задаче используют её номер вместо обычного чата.
func chatPath(h chat.Head, action string) string {
	if id, ok := directory.TaskString(h.TaskID); ok {
		return "/api/tasks/" + id + "/" + action
	}
	if action == "chat" {
		return "/api/chat"
	}
	return "/api/chat/" + action
}

// Копируем только разрешённые для конкретной операции поля снимка.
// Серверные поля сохраняются в хранилище, но не попадают в тело запуска произвольно.
func copyFields(dst, src object, fields ...string) {
	for _, field := range fields {
		if value, ok := src[field]; ok {
			dst[field] = value
		}
	}
}
