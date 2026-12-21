package board

import (
	"context"
	"encoding/json"
	"strings"
)

// Данные формы не задают маршрут. Проект относится только к выбранному
// трекеру, значение от предыдущего подключения использовать нельзя.
func (q Query) validInput() bool {
	switch q.Kind {
	case "create":
		return strings.TrimSpace(q.Title) != "" && optionalID(q.Group) && q.Meeting.valid()
	case "check":
		return numberPattern.MatchString(q.Item)
	case "comment":
		return strings.TrimSpace(q.Text) != ""
	case "shelf":
		return !q.Value || strings.TrimSpace(q.Title) != ""
	}
	return true
}

// При сетевой ошибке неизвестно, успел ли поставщик выполнить запись.
// В таком случае не повторяем команду и просим свериться со свежим снимком.
func writeFailure(failure string) Page {
	switch failure {
	case "access", "expired", "rejected", "largeFile":
		return Page{Error: failure}
	}
	return Page{Error: "boardUnconfirmed"}
}

// Только команды из разрешённого набора получают метод и путь.
// Личные отметки сохраняются отдельно от изменений во внешнем трекере.
func write(ctx context.Context, port int, q Query) Page {
	method := "POST"
	path := q.path() + "/" + q.Kind
	payload := map[string]any{}
	switch q.Kind {
	case "favorite", "shelf", "seen":
		return savePersonal(ctx, port, q)
	case "start", "pause", "stop":
		path = q.path() + "/timer/" + q.Kind
	case "complete", "renew", "approve", "disapprove":
	case "create":
		path = q.prefix() + "/tasks"
		payload["board"] = q.Driver
		payload["title"] = strings.TrimSpace(q.Title)
		payload["description"] = q.Text
		if q.Group != "" {
			payload["groupId"] = q.Group
		}
		if q.Meeting != nil {
			q.Meeting.fill(payload)
		}
	case "check":
		method = "PUT"
		path = q.path() + "/checklist/" + q.Item
		payload["complete"] = q.Value
	case "comment":
		payload["text"] = strings.TrimSpace(q.Text)
	case "analyze":
		path = "/api/tasks/" + q.ID + "/analyze"
		payload["source"], payload["taskSource"] = q.Source, q.Source
	default:
		return Page{Error: "invalid"}
	}

	var raw json.RawMessage
	if failure := send(ctx, port, q, method, path, payload, &raw); failure != "" {
		// Выключенный плагин оценки отвечает 404 до обработчика команды.
		// Для этой записи транспортный expired означает недоступность оценки.
		if q.Kind == "analyze" && failure == "expired" {
			return Page{Error: "boardUnsupported"}
		}
		return writeFailure(failure)
	}
	return acknowledgement(q, raw)
}

// Чек-лист подтверждается boolean, возврат и приёмка могут вернуть
// обновлённую задачу. Для создания необходим номер новой задачи.
func acknowledgement(q Query, raw json.RawMessage) Page {
	if q.Kind == "check" && string(raw) == "true" {
		return Page{Changed: true}
	}
	var reply struct {
		OK             *bool
		ID             json.Number
		Title, Outcome string
	}
	if json.Unmarshal(raw, &reply) != nil {
		return writeFailure("invalid")
	}
	if q.Kind == "analyze" {
		switch reply.Outcome {
		case "queued", "already_running", "already_queued":
			return Page{Changed: true}
		default:
			return Page{Error: "boardRejected"}
		}
	}
	ok := reply.OK != nil && *reply.OK
	id := reply.ID.String()
	if q.Kind == "create" && ok && numberPattern.MatchString(id) {
		return Page{ID: id, Changed: true}
	}
	if q.Kind == "renew" || q.Kind == "approve" || q.Kind == "disapprove" {
		ok = ok || reply.OK == nil && id == q.ID && reply.Title != ""
	}
	if ok && q.Kind != "create" && (id == "" || id == q.ID) {
		return Page{Changed: true}
	}
	return writeFailure("invalid")
}

// Перепроверяем полное состояние, присланное личным хранилищем. Иконка
// меняется только по подтверждённому ответу нужной учётной записи.
func savePersonal(ctx context.Context, port int, q Query) Page {
	path := q.prefix() + "/task-"
	method := "DELETE"
	if q.Value {
		method = "PUT"
	}
	payload := map[string]any{}
	switch q.Kind {
	case "seen":
		path += "seen"
		method = "POST"
		payload["taskIds"] = []string{q.ID}
		payload["baseline"] = false
	case "favorite":
		path += "favorites/" + q.ID
	case "shelf":
		path += "shelf/" + q.ID
		if q.Value {
			title := []rune(strings.TrimSpace(q.Title))
			payload["title"] = string(title[:min(300, len(title))])
			payload["reason"] = "manual"
			payload["createIfMissing"] = true
			payload["snapshot"] = map[string]any{"analysis": nil, "pipeline": nil, "b24": nil}
		}
	}
	var data personalData
	if failure := send(ctx, port, q, method, path, payload, &data); failure != "" {
		return writeFailure(failure)
	}
	marks := data.marks(q, q.Kind)
	if marks == nil || marks.IDs[q.ID] != (q.Value || q.Kind == "seen") {
		return writeFailure("invalid")
	}
	p := &Personal{}
	switch q.Kind {
	case "seen":
		p.Seen = marks
	case "favorite":
		p.Favorites = marks
	case "shelf":
		p.Shelf = marks
	}
	return Page{Personal: p, Changed: true}
}
