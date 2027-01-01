package chats

import "context"

// Сервер управляет в том числе привязками без видимого идентификатора сессии.
// При переходе между исполнителями отправляем исходную пару до смены модели.
func resetSession(ctx context.Context, port int, body object) string {
	var reply struct {
		OK    bool
		Reset bool
	}
	if err := writeJSON(ctx, port, "POST", "/api/chat/session/reset", body, &reply, optionErrors); err != "" {
		return err
	}
	if !reply.OK || !reply.Reset {
		return "invalid"
	}
	return ""
}

// Сжатие учитывает задачу и действующую сессию. Сброс просит сервер очистить
// память именно выбранной модели. История не заменяется в обоих случаях.
func memory(ctx context.Context, port int, q Query) Page {
	s, h, err := current(ctx, port, q)
	if err != "" {
		return Page{Error: err}
	}
	if !h.HasSession || !h.ModelRef.Complete() {
		return Page{Error: "expired"}
	}
	body := object{"chatKey": q.ChatID, "modelRef": h.ModelRef}
	if q.Kind == "forget" {
		if err := resetSession(ctx, port, body); err != "" {
			return Page{Error: err}
		}
		return Page{State: "done"}
	}

	if err := h.CheckTarget(); err != "" {
		return Page{Error: err}
	}
	p, err := workspace(ctx, port, q, nil)
	if err != "" {
		return Page{Error: err}
	}
	path := chatPath(h, "compact")
	body["workspaceKey"] = p.WorkspaceKey
	copyFields(body, s.Chat, "workdir", "model", "effort", "mode", "sessionId")
	var reply struct {
		Stopped         bool
		Compact         any
		DeliveryFailure bool
	}
	if err := write(ctx, port, "POST", path, body, &reply); err != "" {
		return Page{Error: err}
	}
	if reply.Stopped || reply.DeliveryFailure || reply.Compact == nil {
		return Page{Error: "rejected"}
	}
	return Page{State: "done"}
}
