package chats

import (
	"context"
	"time"

	"grigdesk.local/tools/client/core/internal/chat"
	"grigdesk.local/tools/client/core/internal/directory"
	"grigdesk.local/tools/client/core/modules/chats/submit"
)

// Данные редактора отделены от остальных аргументов запроса.
// Обе реализации получают одинаковые ограничения и форму реплики.
func (q Query) draft() chat.Draft {
	return chat.Draft{Text: q.Text, Files: q.Files}
}

type submission struct {
	slashCommand string
	userCommand  string

	port   int
	record snapshot
	head   chat.Head
}

// Фиксируем свежий снимок для одного хода. Непрозрачные поля остаются
// в адаптере хранилища и не используются сценарием как источник настроек.
func send(ctx context.Context, port int, q Query) Page {
	if q.SlashCommand != "" && (q.Resume || len(q.Files) > 0 ||
		!directory.ValidSlashCommand(q.SlashCommand, q.Text)) {
		return Page{Error: "invalid"}
	}
	if q.UserCommand != "" && (q.Resume || q.SlashCommand != "" ||
		!directory.ValidUserCommand(q.UserCommand, q.Text)) {
		return Page{Error: "invalid"}
	}

	record, head, err := current(ctx, port, q)
	if err != "" {
		return Page{Error: err}
	}
	// Продолжение действует только на последнюю прерванную реплику.
	// При чужом запуске не превращаем нажатие в уточнение или очередь.
	if q.Resume {
		if !head.Interrupted || len(q.Files) > 0 {
			return Page{Error: "expired"}
		}
		status, failure := loadActivity(ctx, port, q.ChatID)
		if failure != "" {
			return Page{Error: failure}
		}
		if status.Busy {
			return Page{Error: "expired"}
		}
	}

	target := submission{
		port: port, record: record, head: head,
		slashCommand: q.SlashCommand, userCommand: q.UserCommand,
	}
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

// Сервер записывает вопрос вместе с приёмом хода. Клиент отправляет сообщение
// и вложения единожды, не включая переписку и данные служебных шагов.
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
	if s.slashCommand != "" {
		body["slashCommand"] = s.slashCommand
	}
	if s.userCommand != "" {
		body["userCommand"] = s.userCommand
	}
	var ack submit.Ack
	err := write(ctx, s.port, "POST", chatPath(s.head, "chat"), body, &ack)
	return ack, err
}
