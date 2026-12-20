package chats

import (
	"context"
	"time"

	"grigdesk.local/tools/client/core/internal/chat"
	"grigdesk.local/tools/client/core/modules/chats/submit"
)

// Данные редактора отделены от остальных аргументов запроса.
// Обе реализации получают одинаковые ограничения и форму реплики.
func (q Query) draft() chat.Draft {
	return chat.Draft{Text: q.Text, Files: q.Files}
}

type submission struct {
	port   int
	record snapshot
	head   chat.Head
}

// Фиксируем свежий снимок для одного хода. Непрозрачные поля остаются
// в адаптере хранилища и не используются сценарием как источник настроек.
func send(ctx context.Context, port int, q Query) Page {
	record, head, err := current(ctx, port, q)
	if err != "" {
		return Page{Error: err}
	}
	target := submission{port: port, record: record, head: head}
	result := submit.Send(ctx, target, submit.Request{
		Head:     head,
		Revision: q.Revision,
		Draft:    q.draft(),
		TurnID:   randomID(),
		SentAt:   time.Now().UnixMilli(),
	})
	return Page{TurnID: result.TurnID, State: result.State, Error: result.Error}
}

// Preview запрашивает текущую папку без предложения её сменить.
// Ключ используется только в запуске, для которого он был получен.
func (s submission) Preview(ctx context.Context) (chat.Preview, string) {
	return previewWorkspace(ctx, s.port, s.head.ID, nil)
}

// Upload возвращает ссылку от сервера, которому принадлежит разговор.
// Проверки локального пути и размера выполняет файловый адаптер.
func (s submission) Upload(ctx context.Context, path string) (chat.Attachment, string) {
	return upload(ctx, s.port, path)
}

// Save добавляет реплику к исходному окну без пересборки старых сообщений.
// При ошибочном формате хранилища отказываемся от замены истории.
func (s submission) Save(ctx context.Context, msg chat.Message) (chat.Receipt, string) {
	messages, ok := s.record.Chat["messages"].([]any)
	if !ok {
		return chat.Receipt{}, "invalid"
	}
	user := object{"role": msg.Role, "text": msg.Text, "sentAt": msg.SentAt, "turnId": msg.TurnID}
	if len(msg.Attachments) > 0 {
		user["attachments"] = msg.Attachments
	}
	s.record.Chat["messages"] = append(messages, user)
	return save(ctx, s.port, s.record, msg.SentAt)
}

// Start берёт параметры модели из подтверждённого снимка.
// Ссылки на вложения и идентификатор хода совпадают с записанными в историю.
func (s submission) Start(ctx context.Context, key string, msg chat.Message) (submit.Ack, string) {
	body := object{
		"message":      msg.Text,
		"turnId":       msg.TurnID,
		"sentAt":       msg.SentAt,
		"chatKey":      s.head.ID,
		"workspaceKey": key,
	}
	copyFields(body, s.record.Chat, "workdir", "model", "modelRef",
		"mode", "modeSelection", "effort", "sessionId")
	if len(msg.Attachments) > 0 {
		body["attachments"] = msg.Attachments
	}
	var ack submit.Ack
	err := write(ctx, s.port, "POST", chatPath(s.head, "chat"), body, &ack)
	return ack, err
}
