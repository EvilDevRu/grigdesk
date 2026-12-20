// Package submit управляет одной отправкой и решает, когда можно запустить исполнителя.
// Хранилище, загрузка вложений и запуск доступны через узкий контракт одного разговора.
package submit

import (
	"context"

	"grigdesk.local/tools/client/core/internal/chat"
)

type Target interface {
	Preview(context.Context) (chat.Preview, string)
	Upload(context.Context, string) (chat.Attachment, string)
	Save(context.Context, chat.Message) (chat.Receipt, string)
	Start(context.Context, string, chat.Message) (Ack, string)
}

type Request struct {
	Head     chat.Head
	Revision int64
	Draft    chat.Draft
	TurnID   string
	SentAt   int64
}

type Ack struct {
	Accepted bool
	TurnID   string
}

type Result struct {
	Error  string
	TurnID string
	State  string
}

// Send привязывает загрузку и запуск к одной проверенной рабочей области.
// Пока хранилище не подтвердило реплику целиком, запуск запрещён.
func Send(ctx context.Context, target Target, r Request) Result {
	if !r.Draft.Valid() || !chat.ValidID(r.TurnID) {
		return Result{Error: "invalid"}
	}
	if !r.Head.CanEdit(r.Revision) {
		return Result{Error: "expired"}
	}
	if err := r.Head.CheckTarget(); err != "" {
		return Result{Error: err}
	}

	preview, err := target.Preview(ctx)
	if err != "" {
		return Result{Error: err}
	}
	if err := preview.Check(r.Revision); err != "" {
		return Result{Error: err}
	}

	msg := r.Draft.Message(r.SentAt, r.TurnID)
	for _, path := range r.Draft.Files {
		file, err := target.Upload(ctx, path)
		if err != "" {
			return Result{Error: err}
		}
		msg.Attachments = append(msg.Attachments, file)
	}

	saved, err := target.Save(ctx, msg)
	if err != "" {
		return Result{Error: err}
	}
	if err := saved.Check(); err != "" {
		return Result{Error: err}
	}

	ack, err := target.Start(ctx, preview.WorkspaceKey, msg)
	return outcome(r.TurnID, ack, err)
}

// При потере подтверждения проверяем тот же ход без повторной отправки.
// При явном отказе сообщаем, что реплика уже попала в историю.
func outcome(id string, ack Ack, err string) Result {
	if err == "offline" || err == "invalid" {
		return Result{TurnID: id, State: "checking"}
	}
	if err != "" {
		return Result{Error: err, State: "saved"}
	}
	if !ack.Accepted || ack.TurnID != id {
		return Result{Error: "invalid", State: "saved"}
	}
	return Result{TurnID: id, State: "running"}
}
