package pipeline

import (
	"strings"

	"grigdesk.local/tools/client/core/platform/api"
)

// В обсуждении допустим только вопрос или ответ. Отдельная команда
// изменения требует номера решения, цели либо ровно одного предложения.
func (q Query) validIntent() bool {
	if q.Kind == "stopArbiter" {
		return conversationPattern.MatchString(q.Conversation) && validText(q.OperationID, 500) &&
			q.Decision == nil && q.Text == "" && q.Proposal == "" && q.Target == "" && q.Key == ""
	}
	if q.Kind == "start" && q.Conversation == "" {
		return q.Decision == nil && q.Text == ""
	}
	if !conversationPattern.MatchString(q.Conversation) || q.Decision == nil || !positiveOrZero(*q.Decision) {
		return false
	}
	switch q.Kind {
	case "start":
		return q.Text == "" && q.Proposal == "" && q.Target == "" && q.Question == "" && q.Option == ""
	case "discuss":
		if q.Question == "" {
			return q.Option == "" && validText(q.Text, 16000)
		}
		return validText(q.Question, 80) && (q.Option == "" && validText(q.Text, 16000) ||
			q.Text == "" && validText(q.Option, 80))
	case "apply", "diagnose":
		return validText(q.Proposal, 80) && q.Text == ""
	case "custom":
		return symbolPattern.MatchString(q.Target) && validText(q.Text, 20000) &&
			!strings.Contains(q.Text, "\t")
	case "retry":
		return symbolPattern.MatchString(q.Target) && q.Text == ""
	}
	return false
}

// Текст обсуждения отправляется без классификации по ключевым словам.
// Для повтора команды даже пустое поле instruction недопустимо.
func (q Query) intentBody(identity stop, caps Capabilities) (string, payload) {
	body := payload{
		"requestId":    api.OperationID(),
		"expectedStop": identity,
	}
	if q.Kind == "start" {
		if q.Decision != nil {
			body["decisionRevision"] = *q.Decision
		}
		return arbiterPath, body
	}

	path := arbiterPath + "/" + q.Conversation
	body["decisionRevision"] = *q.Decision
	switch q.Kind {
	case "discuss":
		if q.Question == "" {
			body["text"] = q.Text
		} else {
			body["questionId"] = q.Question
			if q.Option != "" {
				body["optionId"] = q.Option
			} else {
				body["customAnswer"] = q.Text
			}
		}
		return path + "/messages", body
	case "diagnose":
		body["proposalId"] = q.Proposal
		return path + "/diagnose", body
	}
	if caps.Status != "supported" {
		return "", nil
	}
	if q.Kind == "apply" {
		body["proposalId"] = q.Proposal
		return path + "/apply", body
	}
	for _, target := range caps.Targets {
		if target.Node != q.Target {
			continue
		}
		action := payload{"targetNode": q.Target}
		if q.Kind == "retry" && target.Retry && target.Kind == "command" && q.Target == identity.Node {
			action["kind"] = "retry_command"
		} else if q.Kind == "custom" && target.Accepts && target.Kind == "agent" {
			action["kind"] = "return_to_node"
			if q.Target == identity.Node {
				action["kind"] = "replay_current"
			}
			action["instruction"] = q.Text
		} else {
			return "", nil
		}
		body["customAction"] = action
		return path + "/apply", body
	}
	return "", nil
}

// Сопоставляем остановку с текущим диалогом. Ревизия решения остаётся
// прочитанной человеком, её атомарную проверку выполняет сервер.
func (c connection) intent(h head) (mutation, string) {
	identity, current, failure := c.context(h)
	if failure != "" {
		return mutation{}, failure
	}
	if c.Kind == "stopArbiter" {
		if current.ID != c.Conversation || current.State != "analyzing" {
			return mutation{}, "expired"
		}

		// В одном диалоге бывает несколько разборов одной остановки.
		// Не подставляем ID нового хода вместо подтверждённого человеком.
		doc, failure := c.snapshot(current.ID)
		if failure != "" {
			return mutation{}, failure
		}
		if doc.Identity != identity || doc.ReadingID != c.OperationID {
			return mutation{}, "expired"
		}

		return mutation{
			suffix: arbiterPath + "/stop",
			body:   payload{"operationId": c.OperationID},
		}, ""
	}

	ready := current.State == "awaiting_user" || current.State == "interrupted"
	start := current.ID == "" && current.State == "idle"
	repeat := current.ID != "" && current.State == "interrupted" && current.CanRetry
	if current.ID != c.Conversation || c.Kind == "start" && !start && !repeat ||
		c.Kind != "start" && !ready {
		return mutation{}, "expired"
	}
	path, body := c.intentBody(identity, current.Caps)
	return mutation{
		suffix: path,
		body:   body,
	}, ""
}
