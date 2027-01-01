package chats

import (
	"bytes"
	"context"
	"encoding/json"

	"grigdesk.local/tools/client/core/internal/chat"
	"grigdesk.local/tools/client/core/platform/transport"
)

type snapshot struct {
	Chat                  object
	Window                struct{ Total int }
	ServerHistoryProtocol int
	ChatOptionsProtocol   int
}

// Для сверки записи нужны поля чата и последняя реплика с признаком прерывания.
// Запросы для показа и прокрутки переписки используют свой размер страницы.
func (q Query) checkWindow() Query {
	return Query{Kind: "history", ChatID: q.ChatID, RouteProfile: q.RouteProfile, Limit: 1}
}

// Сверяем ревизию и адресата до записи. Исходные поля запуска берём из того же
// ответа, чтобы не подменить настройки, уже изменённые другим окном.
func current(ctx context.Context, port int, q Query) (snapshot, chat.Head, string) {
	var s snapshot
	window := q.checkWindow()
	data, err := transport.Get(ctx, port, window.path())
	if err != "" {
		return s, chat.Head{}, err
	}
	page := decodeHistory(data, window)
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.UseNumber()
	if page.Error != "" {
		return s, chat.Head{}, page.Error
	}
	if decoder.Decode(&s) != nil {
		return s, chat.Head{}, "invalid"
	}
	if s.ServerHistoryProtocol != 1 {
		return s, chat.Head{}, "incompatible"
	}
	if !page.Chat.CanEdit(q.Revision) {
		return s, chat.Head{}, "expired"
	}

	head := *page.Chat
	// Для адреса берём исходный JSON-номер из снимка без округления в float64.
	if number, ok := s.Chat["taskId"].(json.Number); ok {
		head.TaskID = number
	}
	return s, head, ""
}

// Идентификаторы исполнителя и модели образуют пару. Права от другого исполнителя
// не переносятся, а отсутствующая скорость означает наследование.
func setOptions(record object, o chat.Options) {
	record["modelRef"] = o.ModelRef
	record["model"] = o.ModelRef.Model
	record["effort"] = o.Effort
	record["mode"] = o.Mode
	record["modeSelection"] = nil
	record["speed"] = nil
	if o.Speed != "" {
		record["speed"] = o.Speed
	}
}
