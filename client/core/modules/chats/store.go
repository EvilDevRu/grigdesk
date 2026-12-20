package chats

import (
	"bytes"
	"context"
	"encoding/json"

	"grigdesk.local/tools/client/core/internal/chat"
	"grigdesk.local/tools/client/core/platform/transport"
)

type snapshot struct {
	Chat   object
	Window object
}

// Читаем последнее окно перед правкой, сохраняя неизвестные поля, шаги и вложения.
// Старое состояние экрана не должно менять настройки, уже изменённые другим окном.
func current(ctx context.Context, port int, q Query) (snapshot, chat.Head, string) {
	var s snapshot
	data, err := transport.Get(ctx, port, Query{Kind: "history", ChatID: q.ChatID}.path())
	if err != "" {
		return s, chat.Head{}, err
	}
	page := decodeHistory(data, q)
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.UseNumber()
	if page.Error != "" || decoder.Decode(&s) != nil || s.Window["baseHash"] == nil {
		return s, chat.Head{}, "invalid"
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
	delete(record, "modeSelection")
	record["speed"] = nil
	if o.Speed != "" {
		record["speed"] = o.Speed
	}
}

// При наличии окна передаём его вместе с исходными полями разговора.
// Подтверждение записи одинаково для параметров чата и отправки сообщения.
func save(ctx context.Context, port int, s snapshot, now int64) (chat.Receipt, string) {
	path := "/api/chat/store/chat"
	s.Chat["updatedAt"] = now
	body := object{"chat": s.Chat, "archived": false}
	if s.Window != nil {
		path += "/window"
		body["window"] = s.Window
	}
	var receipt chat.Receipt
	err := write(ctx, port, "PUT", path, body, &receipt)
	return receipt, err
}
