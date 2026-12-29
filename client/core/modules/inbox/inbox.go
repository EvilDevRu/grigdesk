// Package inbox открывает точное обращение и передаёт решения общей очереди.
// В списке оболочки остаются только краткие подписи и непрозрачные ссылки.
package inbox

import (
	"context"
	"encoding/json"
	"time"

	"grigdesk.local/tools/client/core/incoming"
	"grigdesk.local/tools/client/core/platform/events"
	"grigdesk.local/tools/client/core/platform/transport"
)

type Query struct {
	Kind            string
	Ref             string
	Preview         bool
	History         bool
	ChatID          int64
	ThreadID        int64
	Revision        string
	MessageRefs     []string
	DecisionID      string
	DecisionVersion int
	Note            string
	Board           string
	Generation      *int64
	GroupID         int64
}

type Reply struct {
	TaskBoards   []incoming.TaskBoard `json:"taskBoards"`
	FilesOmitted bool                 `json:"filesOmitted,omitempty"`
	Error        string               `json:"error,omitempty"`
	Rows         []Row                `json:"rows,omitempty"`
	Partial      bool                 `json:"partial,omitempty"`
	Truncated    bool                 `json:"truncated,omitempty"`
	Judging      string               `json:"judging,omitempty"`
	Item         *incoming.Card       `json:"item,omitempty"`
	ReadOnly     bool                 `json:"readOnly,omitempty"`
	Changed      bool                 `json:"changed,omitempty"`
	TaskID       string               `json:"taskId,omitempty"`
	Notice       string               `json:"notice,omitempty"`
}

// Постановка задачи может потребовать разбора вложений. У ожидания SSE
// свой короткий срок, чтобы переснять состояние после разрыва потока.
func Timeout(q Query) time.Duration {
	if q.Kind == "task" {
		return 5 * time.Minute
	}
	return 40 * time.Second
}

// Открытие сверяет ref в свежей разрешённой очереди. Если сообщения
// перегруппировались, соседнее обращение вместо исходного не открываем.
func Handle(ctx context.Context, port int, q Query) Reply {
	if q.Kind == "watch" && port != 0 {
		return watch(ctx, port)
	}
	if q.Kind == "list" {
		return list(ctx, port, q)
	}
	if !incoming.ValidRef(q.Ref) {
		return Reply{Error: "invalid"}
	}
	if q.Kind != "detail" {
		return decide(ctx, port, q)
	}
	feed, failure := incoming.Read(ctx, port, q.ChatID, q.ThreadID)
	if failure != "" {
		return Reply{Error: failure}
	}
	for i, item := range feed.Items {
		if item.Ref == q.Ref {
			reply := Reply{Rows: []Row{summarize(&feed.Items[i])}}
			reply.selectItem(port, feed, &feed.Items[i])
			return reply
		}
	}
	return Reply{Error: "inboxChanged"}
}

// Все вкладки делят один поток событий. Отменяется подписка именно
// текущего чтения, чтобы не закрывать соединение других разделов.
func watch(ctx context.Context, port int) Reply {
	wait, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	stream, _ := events.Shared.SubscribeReady(wait, port, "inbox-changed", "trackers-changed")
	select {
	case <-wait.Done():
		return Reply{}
	case _, ok := <-stream:
		if !ok {
			return Reply{Error: "offline"}
		}
		return Reply{Changed: true}
	}
}

var failures = map[string]string{
	"stale_item":                   "inboxChanged",
	"stale_decision":               "inboxChanged",
	"stale_policy":                 "inboxChanged",
	"account_changed":              "inboxChanged",
	"no_b24":                       "inboxNoTracker",
	"tracker_disabled":             "inboxBoardChanged",
	"tracker_not_found":            "inboxBoardChanged",
	"tracker_context_changed":      "inboxBoardChanged",
	"tracker_bad_request":          "inboxTaskFields",
	"attachments_skipped":          "inboxAttachment",
	"attachment_analysis_required": "inboxAttachment",
	"indeterminate_task_commit":    "inboxUncertain",
}

// Записываем только выбранные сообщения. Восстановление решения дополнительно
// привязано к его версии. При сетевой ошибке повтор постановки недопустим.
func decide(ctx context.Context, port int, q Query) Reply {
	if port == 0 || !incoming.ValidRevision(q.Revision) || len(q.MessageRefs) == 0 {
		return Reply{Error: "invalid"}
	}
	seen := make(map[string]bool)
	for _, id := range q.MessageRefs {
		if seen[id] || !incoming.ValidRef(id) {
			return Reply{Error: "invalid"}
		}
		seen[id] = true
	}

	body := map[string]any{
		"revision":    q.Revision,
		"messageRefs": q.MessageRefs,
	}
	switch q.Kind {
	case "task":
		if q.Board != "" || q.Generation != nil || q.GroupID != 0 {
			if !incoming.ValidRef(q.Board) || q.Generation == nil || *q.Generation < 0 || q.GroupID < 0 {
				return Reply{Error: "invalid"}
			}
			body["board"] = q.Board
			body["generation"] = *q.Generation
			if q.GroupID > 0 {
				body["groupId"] = q.GroupID
			}
		}
		if q.Note != "" {
			body["operatorNote"] = q.Note
		}
	case "dismiss":
	case "reset":
		if q.DecisionID == "" || q.DecisionVersion < 1 {
			return Reply{Error: "invalid"}
		}
		body["decisionId"] = q.DecisionID
		body["decisionVersion"] = q.DecisionVersion
	default:
		return Reply{Error: "invalid"}
	}
	data, _ := json.Marshal(body)
	path := "/api/inbox/items/" + q.Ref + "/" + q.Kind
	raw, failure := transport.Exchange(ctx, port, "POST", path, data, transport.Options{
		MIME:            "application/json",
		ErrorCodes:      failures,
		MapServerErrors: true,
	})
	var receipt struct {
		TaskID       string
		FilesOmitted bool
		Decision     json.RawMessage
		Notification struct {
			Enabled bool
			Sent    bool
		}
	}
	if failure == "" && (json.Unmarshal(raw, &receipt) != nil || len(receipt.Decision) == 0 ||
		q.Kind == "task" && receipt.TaskID == "") {
		failure = "invalid"
	}
	if q.Kind == "task" && (failure == "offline" || failure == "invalid" || failure == "oversized") {
		failure = "inboxUncertain"
	}
	if failure != "" {
		return Reply{Error: failure}
	}

	// Уведомление доставляется после создания задачи. Неудача этой
	// отправки не должна предлагать повторную постановку в трекере.
	reply := Reply{TaskID: receipt.TaskID, FilesOmitted: receipt.FilesOmitted}
	if receipt.Notification.Enabled && !receipt.Notification.Sent {
		reply.Notice = "inboxNotifyFailed"
	}

	return reply
}
