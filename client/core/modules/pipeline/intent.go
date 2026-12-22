package pipeline

import (
	"crypto/rand"
	"fmt"
	"strings"
)

// Идентификатор выдаётся отдельному подтверждению, а не каждому
// обновлению страницы или смене выбранного предложения.
func requestID() string {
	var data [16]byte
	rand.Read(data[:])
	data[6] = data[6]&0x0f | 0x40
	data[8] = data[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", data[:4], data[4:6], data[6:8], data[8:10], data[10:])
}

// В обсуждении допустим только вопрос или ответ. Отдельная команда
// изменения требует номера решения, цели либо ровно одного предложения.
func (q Query) validIntent() bool {
	if q.Kind == "start" {
		return q.Conversation == "" && q.Decision == nil && q.Text == ""
	}
	if !conversationPattern.MatchString(q.Conversation) || q.Decision == nil || !positiveOrZero(*q.Decision) {
		return false
	}
	switch q.Kind {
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
		"requestId":    requestID(),
		"expectedStop": identity,
	}
	if q.Kind == "start" {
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
	ready := current.State == "awaiting_user" || current.State == "interrupted"
	if current.ID != c.Conversation || c.Kind == "start" && current.State != "idle" ||
		c.Kind != "start" && !ready {
		return mutation{}, "expired"
	}
	path, body := c.intentBody(identity, current.Caps)
	return mutation{
		suffix: path,
		body:   body,
	}, ""
}
