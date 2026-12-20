package chats

import (
	"context"
	"encoding/json"

	"grigdesk.local/tools/client/core/platform/transport"
)

// Опрос касается только отправленного этим окном хода. Остановка привязана к runId,
// а ход на стадии приёма ещё не имеет привязки к чату и недоступен для остановки.
func follow(ctx context.Context, port int, q Query) Page {
	var status struct {
		Turns map[string]struct {
			ChatKey string
			State   string
		}
	}
	data, err := transport.Get(ctx, port, "/api/chat/turns?ids="+q.TurnID)
	if err != "" {
		return Page{Error: err}
	}
	if json.Unmarshal(data, &status) != nil {
		return Page{Error: "invalid"}
	}
	t := status.Turns[q.TurnID]
	if t.State == "accepting" {
		return Page{
			State:  "accepting",
			TurnID: q.TurnID,
		}
	}
	if t.ChatKey != q.ChatID {
		progress(port, q, true)
		return Page{Error: "unknownTurn"}
	}
	if t.State == "done" {
		progress(port, q, true)
		body := object{"loadedIds": []string{}, "deliveryIds": []string{q.ChatID}, "knownIds": []string{q.ChatID}}
		if err := write(ctx, port, "POST", "/api/chat/store/reconcile", body, nil); err != "" {
			return Page{Error: err}
		}
		return Page{State: "done"}
	}
	if q.Kind == "stop" {
		runID := activeRun(ctx, port, q)
		if runID == "" {
			return Page{Error: "expired"}
		}
		expected := object{"runId": runID, "queued": []string{}}
		body := object{"chatKey": q.ChatID, "expected": expected}
		if err := write(ctx, port, "POST", "/api/chat/stop", body, nil); err != "" {
			return Page{Error: err}
		}
	}
	return Page{State: t.State, TurnID: q.TurnID, Details: progress(port, q, false)}
}

// /turns сообщает состояние, но не runId. Связываем его с запуском только
// по полной паре идентификаторов, даже когда в том же чате уже другой ход.
func activeRun(ctx context.Context, port int, q Query) string {
	data, err := transport.Get(ctx, port, "/api/chat/active")
	var result struct {
		Active []struct {
			ChatKey string
			TurnID  string
			RunID   string
		}
	}
	if err != "" || json.Unmarshal(data, &result) != nil {
		return ""
	}
	for _, run := range result.Active {
		if run.ChatKey == q.ChatID && run.TurnID == q.TurnID {
			return run.RunID
		}
	}
	return ""
}
