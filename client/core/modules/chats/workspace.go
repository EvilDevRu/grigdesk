package chats

import (
	"context"

	"grigdesk.local/tools/client/core/internal/chat"
)

// Предпросмотр получает непрозрачный ключ рабочей области от сервера.
// Один запрос обслуживает выбор папки, отправку сообщения и сжатие памяти.
func previewWorkspace(ctx context.Context, port int, id string, candidate object) (chat.Preview, string) {
	var result chat.Preview
	body := object{"chatKey": id}
	if candidate != nil {
		body["candidate"] = candidate
	}
	err := write(ctx, port, "POST", "/api/chat/workdir/preview", body, &result)
	return result, err
}

// Смена папки и сжатие памяти продолжаются только при совпадении версий.
// При отправке эту же проверку выполняет сам сценарий до загрузки файлов.
func workspace(ctx context.Context, port int, q Query, candidate object) (chat.Preview, string) {
	result, err := previewWorkspace(ctx, port, q.ChatID, candidate)
	if err != "" {
		return result, err
	}
	return result, result.Check(q.Revision)
}

// Пустой репозиторий проекта по протоколу задаётся явным null.
// Для общей папки и абсолютного пути лишний ключ запрещён.
func candidate(o chat.Options) object {
	var workdir any = o.Workdir
	if o.Workdir.Kind == "project" && o.Workdir.RepoKey == "" {
		workdir = object{"kind": "project", "projectId": o.Workdir.ProjectID, "repoKey": nil}
	}
	return object{"workdir": workdir, "taskId": o.TaskID}
}

// Предварительная проверка и смена относятся к одному варианту рабочей области.
// Решение об авторизации перехода и доступности папки принимает сам сервер.
func changeWorkspace(ctx context.Context, port int, q Query) Page {
	body := candidate(q.Options)
	p, err := workspace(ctx, port, q, body)
	if err != "" {
		return Page{Error: err}
	}
	body["chatKey"] = q.ChatID
	body["expectedRevision"] = p.Revision
	body["expectedWorkspaceKey"] = p.WorkspaceKey
	body["operationId"] = randomID()
	body["transfer"] = "resume"
	path := "/api/chat/workdir/change?window=1"
	if err := write(ctx, port, "POST", path, body, nil); err != "" {
		return Page{Error: err}
	}
	return Handle(ctx, port, Query{Kind: "history", ChatID: q.ChatID})
}
