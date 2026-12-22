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
	State    string
}

type Result struct {
	Error  string
	TurnID string
	State  string
}

// Send привязывает загрузку и запуск к одной проверенной рабочей области.
// Первую и единственную запись реплики выполняет сервер при приёме хода.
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

	ack, err := target.Start(ctx, preview.WorkspaceKey, msg)
	return outcome(r.TurnID, ack, err)
}

// При потере подтверждения проверяем тот же ход без повторной отправки.
// При явном отказе оставляем черновик. Чужой ответ не подтверждает приём.
func outcome(id string, ack Ack, err string) Result {
	if err == "offline" || err == "invalid" {
		return Result{TurnID: id, State: "checking"}
	}
	if err != "" {
		return Result{Error: err}
	}
	if !ack.Accepted || ack.TurnID != id {
		return Result{TurnID: id, State: "checking"}
	}
	if ack.State == "queued" {
		return Result{TurnID: id, State: "queued"}
	}
	return Result{TurnID: id, State: "running"}
}
