package chats

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"net/url"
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
func write(ctx context.Context, port int, method, path string, body any, out any) string {
	return writeJSON(ctx, port, method, path, body, out, nil)
}

// Дополнительные коды отказа относятся только к выбранной операции.
// Например, занятость при архивации позволяет продолжить обработку группы.
func writeJSON(
	ctx context.Context, port int, method, path string, body, out any, codes map[string]string,
) string {
	data, err := json.Marshal(body)
	if err != nil {
		return "invalid"
	}
	options := transport.Options{MIME: "application/json", ErrorCodes: codes}
	raw, failure := transport.Exchange(ctx, port, method, path, data, options)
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
		if task := q.Options.BoardTask; task != nil && (!task.Valid() || q.Options.TaskID != nil) {
			return Page{Error: "invalid"}
		}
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
	case "delete":
		return deleteChat(ctx, port, q.ChatID)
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
	body := object{"patch": patch}
	var codes map[string]string
	if q.Kind == "archive" {
		body["requireIdle"] = true
		codes = map[string]string{"chat_busy": "chatListBusy"}
	}

	// Прочтение относится к показанной ревизии. Ответ, записанный между показом
	// и записью, меняет ревизию: сервер отвечает 409, и окно сначала перечитает ленту.
	// Ручная отметка «не прочитано» ревизией не связана.
	if q.Kind == "unread" && !q.Value && q.Revision > 0 {
		body["expectedRevision"] = q.Revision
	}
	if err := writeJSON(ctx, port, "PATCH", path, body, &result, codes); err != "" {
		return Page{Error: err}
	}
	if result.Head.ID != q.ChatID {
		return Page{Error: "invalid"}
	}
	return Page{Chat: &result.Head}
}

// DELETE не содержит тела. Сервер подтверждает и случай, когда другой клиент
// уже удалил чат. Только после такого ответа можно убрать локальный черновик.
func deleteChat(ctx context.Context, port int, id string) Page {
	options := transport.Options{ErrorCodes: map[string]string{"chat_busy": "chatListBusy"}}
	raw, failure := transport.Exchange(ctx, port, "DELETE", "/api/chat/store/chat/"+id, nil, options)
	if failure != "" {
		return Page{Error: failure}
	}

	var result struct {
		OK      bool
		Removed *bool
	}
	if json.Unmarshal(raw, &result) != nil || !result.OK || result.Removed == nil {
		return Page{Error: "invalid"}
	}
	return Page{ChatID: id}
}

// Создание и выбор модели меняют только поля карточки. До смены исполнителя
// проверяем протокол записи, чтобы старый сервер не успел сбросить сессию.
func edit(ctx context.Context, port int, q Query) Page {
	// Для пустого чата достаточно свежей карточки выбранного исполнителя.
	// Прежний сервер игнорирует уточнение и возвращает полный список.
	path := "/api/providers?wait=1"
	if q.Kind == "new" && q.Options.ModelRef.Complete() {
		path += "&chatProvider=" + url.QueryEscape(q.Options.ModelRef.Provider)
	}

	raw, err := transport.Get(ctx, port, path)
	if err != "" {
		return Page{Error: err}
	}
	if !q.Options.SupportedBy(catalog.Models(raw)) {
		return Page{Error: "noModel"}
	}

	if q.Kind == "new" {
		// До первой страницы и при обрыве потока у окна ещё нет
		// подтверждения serverHistoryProtocol от текущего подключения.
		if !q.ListTurnReady {
			data, err := transport.Get(ctx, port, "/api/chat/store/list?page=1&archived=0&limit=1")
			if err != "" {
				return Page{Error: err}
			}
			var options struct{ ServerHistoryProtocol int }
			if json.Unmarshal(data, &options) != nil || options.ServerHistoryProtocol != 1 {
				return Page{Error: "incompatible"}
			}
		}

		q.Revision = 0
		return saveOptions(ctx, port, q)
	}

	_, head, failure := current(ctx, port, q)
	if failure != "" {
		return Page{Error: failure}
	}
	if head.ModelRef.Provider == q.Options.ModelRef.Provider ||
		q.RouteProfile != "" && head.ModelRef.Provider == "" && !head.HasSession {
		return saveOptions(ctx, port, q)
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
	_, fresh, failure := current(ctx, port, q)
	if failure != "" || fresh.HasSession || fresh.ModelRef != head.ModelRef {
		return Page{Error: "modelAfterReset"}
	}

	page := saveOptions(ctx, port, q)
	if page.Error != "" {
		return Page{Error: "modelAfterReset"}
	}
	return page
}

// Подтверждение содержит ревизию после сохранения или прежнюю при совпадении
// всех полей. Чтение сверяет именно её, чтобы заметить вмешательство другого окна.
func saveOptions(ctx context.Context, port int, q Query) Page {
	patch := object{}
	if q.Kind == "new" {
		patch = candidate(q.Options)
		if q.Options.BoardTask != nil {
			patch["boardTask"] = q.Options.BoardTask
		}
		if id, ok := directory.TaskString(q.Options.TaskID); ok {
			patch["taskId"] = id
		}
		patch["title"] = strings.TrimSpace(q.Title)
	}
	setOptions(patch, q.Options)
	var result struct{ Head chat.Head }
	body := object{"patch": patch, "expectedRevision": q.Revision}
	path := "/api/chat/store/chat/" + q.ChatID
	if err := write(ctx, port, "PATCH", path, body, &result); err != "" {
		return Page{Error: err}
	}
	if result.Head.ID != q.ChatID || result.Head.Revision < 1 {
		return Page{Error: "invalid"}
	}
	if task := q.Options.BoardTask; q.Kind == "new" && task != nil &&
		(!task.Matches(result.Head.BoardTask) || result.Head.TaskID != nil) {
		return Page{Error: "incompatible"}
	}
	// Для вставки нужна именно карточка каталога, включая проект задачи.
	// Переписку прочитает открывающее чат окно. Неполную шапку уточняем по старой схеме.
	if q.Kind == "new" && result.Head.Updated > 0 {
		return Page{Chat: &result.Head}
	}

	page := Handle(ctx, port, Query{Kind: "history", ChatID: q.ChatID, RouteProfile: q.RouteProfile})
	if q.Kind == "options" && page.Chat != nil && (page.Chat.ModelRef != q.Options.ModelRef ||
		page.Chat.Mode != q.Options.Mode || page.Chat.Effort != q.Options.Effort ||
		page.Chat.Speed != q.Options.Speed || !page.Chat.CanEdit(result.Head.Revision)) {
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
// В PATCH null снимает выбор режима, а при запуске отсутствие выбора задаётся пропуском поля.
func copyFields(dst, src object, fields ...string) {
	for _, field := range fields {
		if value := src[field]; value != nil {
			dst[field] = value
		}
	}
}
