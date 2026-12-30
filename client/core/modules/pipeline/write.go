package pipeline

import (
	"encoding/json"
	"slices"
	"strings"
	"unicode/utf16"

	"grigdesk.local/tools/client/core/platform/transport"
)

type payload map[string]any

type mutation struct {
	suffix string
	body   payload
}

type confirmation struct {
	OK                       bool
	Outcome                  string
	Resumed                  *bool
	Key                      string
	Value                    string
	Node                     string
	ConversationID           string
	OperationID              string
	ArbiterPrepared          bool
	ArbiterPreparationFailed bool
	Operation                struct {
		ID        string
		RequestID string
		Kind      string
		Outcome   string
	}
}

// Сервер задаёт лимит в кодовых единицах UTF-16. Переносы строк
// и отступы допустимы в многострочных ответах человека.
func validText(text string, limit int) bool {
	return strings.TrimSpace(text) != "" && len(utf16.Encode([]rune(text))) <= limit &&
		strings.IndexFunc(text, func(r rune) bool {
			return r < 32 && r != '\n' && r != '\t' || r == 127
		}) < 0
}

// Допуск заново проверяем по точно тому же визиту. Нельзя заменить
// устаревший снимок новым перед отправкой или продолжить после конфликта.
func (c connection) write() Page {
	if !c.validCommand() {
		return Page{Error: "invalid"}
	}
	snapshot, failure := c.verify()
	if failure != "" {
		return Page{Error: failure}
	}
	if snapshot.Terminal != "" && !c.closing() {
		return Page{Error: "expired"}
	}

	card, failure := c.graph()
	if failure != "" {
		return Page{Error: failure}
	}
	card.bind(c.Task, snapshot)
	if (card.Command == "" && !c.closing()) || card.Revision != c.Revision {
		return Page{Error: "expired"}
	}
	if c.Kind == "runnerSave" {
		return c.saveRunner(card)
	}

	var request mutation
	intents := []string{"start", "discuss", "apply", "custom", "retry", "diagnose", "stopArbiter"}
	if slices.Contains(intents, c.Kind) {
		if card.Command != "arbiter" {
			return Page{Error: "expired"}
		}
		request, failure = c.intent(snapshot)
		if failure != "" {
			return Page{Error: failure}
		}
	} else {
		request = c.command(card, snapshot)
	}
	if request.suffix == "" {
		return Page{Error: "expired"}
	}
	return c.send(request)
}

// Значения тела формируются по закрытому набору действий. Решение
// «принять» не может случайно унести черновик отклонения.
func (q Query) validCommand() bool {
	if !q.addressable() || !digestPattern.MatchString(q.Revision) {
		return false
	}
	switch q.Kind {
	case "runnerSave":
		return q.runnerTarget() && q.Change.valid()
	case "approve", "reject":
		return keyPattern.MatchString(q.Key) && strings.HasPrefix(q.Key, "GATE_") &&
			(q.Text == "" || q.Kind == "reject" && validText(q.Text, 20000))
	case "goto":
		return keyPattern.MatchString(q.Key) && (q.Text == "" || validText(q.Text, 20000))
	case "stop", "resume":
		return q.Text == "" && q.Key == ""
	case "retryAuto", "rebind":
		return q.RetryUntil > 0 && q.Text == "" && q.Key == "" && q.Conversation == "" &&
			q.Decision == nil && q.Proposal == "" && q.Target == ""
	case "close", "down":
		return q.Closure != nil && q.Closure.Kind == q.Kind && q.Text == "" && q.Key == ""
	case "answer":
		return validText(q.Text, 20000)
	default:
		return q.validIntent()
	}
}

// Повтор на воротах не требует открытого диалога сбоя и не передаёт
// решение о приёмке. Срок проверяется по графу той же паузы.
func (p *Card) retryFor(h head) *ArbiterRetry {
	if h.Mobile == nil || h.Running {
		return nil
	}
	if p.Command == "gate" && h.Mobile.State == "paused" && p.Stall == nil {
		return p.GateRetry
	}
	if p.Command == "arbiter" && h.Mobile.State == "stopped" && p.Stall != nil {
		return p.Stall.ArbiterRetry
	}
	return nil
}

// На этапе решения отправляем основание, которое человек прочитал.
// Проверка неизменности файла выполняется самим сервером внутри операции.
func (q Query) command(card *Card, h head) mutation {
	body := payload{}
	switch {
	case h.Mobile != nil:
		body["expectedMobile"] = h.Mobile
	case h.Prelude != nil:
		body["expectedPrelude"] = h.Prelude
	case h.Closed != nil && q.closing():
		body["expectedPrelude"] = h.Closed
	default:
		return mutation{}
	}

	switch q.Kind {
	case "retryAuto", "rebind":
		retry := card.retryFor(h)
		if retry == nil || !retry.CanRetryNow || retry.Until != q.RetryUntil {
			return mutation{}
		}
		body["retryUntil"] = retry.Until
		if q.Kind == "rebind" {
			if retry.Reason != "runtime" {
				return mutation{}
			}
			return mutation{
				suffix: "/runtime-rebind",
				body:   body,
			}
		}
		return mutation{
			suffix: arbiterPath + "/retry",
			body:   body,
		}
	case "close", "down":
		if !h.Running && q.canClose(card) {
			body["expectedFePort"] = q.Closure.Port
			path := "/close"
			if q.Kind == "down" {
				path = "/sandbox/down"
			}
			return mutation{
				suffix: path,
				body:   body,
			}
		}
	case "stop", "resume":
		if q.Kind == card.Command {
			return mutation{
				suffix: "/" + q.Kind,
				body:   body,
			}
		}
	case "approve", "reject":
		node := card.find(card.Current)
		if card.Command != "gate" || node == nil || node.Key != q.Key {
			return mutation{}
		}
		if node.Document != "" {
			if q.Document != node.Document || !digestPattern.MatchString(q.Basis) {
				return mutation{}
			}
			body["expectedBasis"] = payload{
				"name": q.Document,
				"hash": q.Basis,
			}
		}
		if q.Text != "" {
			body["comment"] = q.Text
		}
		return mutation{
			suffix: "/gate/" + q.Key + "/" + q.Kind,
			body:   body,
		}
	case "goto":
		if h.Mobile == nil || h.Running {
			return mutation{}
		}
		for _, node := range card.Nodes {
			if node.Rewind && node.Key == q.Key && node.ID == q.Target {
				if node.Kind == "code" && q.Text != "" {
					return mutation{}
				}
				if q.Text != "" {
					body["comment"] = q.Text
				}
				return mutation{
					suffix: "/stage/" + q.Key + "/running",
					body:   body,
				}
			}
		}
	case "answer":
		if card.Command == "answer" && h.Prelude != nil && h.Prelude.Bootstrap != nil {
			stop := h.Prelude.Bootstrap
			return mutation{
				suffix: "/bootstrap-answer",
				body: payload{
					"profile":  q.Profile,
					"attempt":  q.Attempt,
					"phase":    "bootstrap",
					"node":     "scout",
					"visitId":  stop.ID,
					"stopHash": stop.Hash,
					"answer":   q.Text,
				},
			}
		}
	}
	return mutation{}
}

// Один POST на подтверждение, без автоматического повтора. Сетевая
// ошибка после отправки не доказывает, что движок не записал решение.
func (c connection) send(request mutation) Page {
	raw, err := json.Marshal(request.body)
	if err != nil {
		return Page{Error: "invalid"}
	}

	opts := transport.Options{
		MIME:            "application/json",
		MapServerErrors: c.closing(),
		ErrorCodes: map[string]string{
			"bootstrap_answer_unconfirmed": "pipeUnconfirmed",
			"gate_rejected":                "pipeRejected",
			"goto_rejected":                "pipeRejected",
			"comment_too_long":             "pipeLong",
			"hold_pending":                 "pipePreparing",
			"unsupported_speed":            "prefSpeedUnavailable",
			"stale_operation":              "expired",
		},
	}
	if c.closing() {
		opts.ErrorCodes = map[string]string{
			"hold_pending":                         "pipePreparing",
			"running":                              "pipeStopFirst",
			"sandbox_changed":                      "pipeStandChanged",
			"sandbox_alive":                        "pipeStandChanged",
			"shared_workspace_lifecycle_forbidden": "pipeStandChanged",
			"not_configured":                       "pipeDownUnavailable",
			"bad_prelude_action":                   "pipeUpdateServer",
			"abandon_failed":                       "pipeCloseFailed",
			"sandbox_down_failed":                  "pipeDownFailed",
			"sandbox_archive_failed":               "pipeArchiveFailed",
		}
	}
	reply, failure := transport.Exchange(c.ctx, c.port, "POST", c.path()+request.suffix, raw, opts)
	if failure != "" {
		if failure == "offline" || failure == "oversized" || failure == "invalid" {
			failure = "pipeUnconfirmed"
		}
		return Page{Error: failure}
	}
	if c.closing() {
		return c.closeReceipt(reply)
	}
	var result confirmation
	if json.Unmarshal(reply, &result) != nil {
		return Page{Error: "pipeUnconfirmed"}
	}
	return c.receipt(request, result)
}

// При записи решения и отдельном отказе запуска заново разрешён
// только запуск. Подтверждение арбитра означает постановку в очередь.
func (q Query) receipt(request mutation, result confirmation) Page {
	if id, ok := request.body["requestId"].(string); ok {
		op := result.Operation
		kind := q.Kind
		if kind == "custom" || kind == "retry" {
			kind = "apply"
		}

		if conversationPattern.MatchString(result.ConversationID) && result.OperationID != "" &&
			(q.Conversation == "" || q.Conversation == result.ConversationID) &&
			op.ID == result.OperationID && op.RequestID == id && op.Kind == kind &&
			(op.Outcome == "queued" || op.Outcome == "running") {
			return Page{Notice: "pipeQueued"}
		}
		return Page{Error: "pipeUnconfirmed"}
	}
	if !result.OK {
		return Page{Error: "pipeUnconfirmed"}
	}
	switch q.Kind {
	case "stopArbiter":
		if result.Outcome == "stopped" {
			return Page{Notice: "pipeReviewStopped"}
		}
		if result.Outcome == "not_running" {
			return Page{Notice: "pipeReviewEnded"}
		}
	case "retryAuto":
		if result.Outcome == "scheduled" {
			return Page{Notice: "pipeAutoQueued"}
		}
	case "rebind":
		if result.ArbiterPrepared {
			return Page{Notice: "pipeArbiterRebound"}
		}
		// Снятие закрепления успешно и без автоматического решения: это штатный
		// итог, а не ошибка. Ошибка — только подтверждённый отказ подготовки.
		if result.ArbiterPreparationFailed {
			return Page{Error: "pipeRebindPending"}
		}
		return Page{Notice: "pipeRebindUnpinned"}
	case "approve", "reject", "goto":
		if result.Resumed == nil || result.Key != q.Key ||
			q.Kind == "approve" && result.Value != "approved" ||
			q.Kind == "reject" && result.Value != "rejected" || q.Kind == "goto" && result.Node != q.Target {
			break
		}
		if !*result.Resumed {
			return Page{Notice: "pipeSavedPaused"}
		}
		return Page{Notice: "pipeResumed"}
	case "answer":
		if result.Outcome == "recorded" {
			return Page{Notice: "pipeAnswered"}
		}
	case "resume":
		if result.Outcome == "launched" || result.Outcome == "already_running" {
			return Page{Notice: "pipeStarted"}
		}
	case "stop":
		if result.Outcome == "stop_sent" {
			return Page{Notice: "pipeStopping"}
		}
		if result.Outcome == "stopped" || result.Outcome == "not_running" {
			return Page{Notice: "pipeStopped"}
		}
	}
	return Page{Error: "pipeUnconfirmed"}
}
