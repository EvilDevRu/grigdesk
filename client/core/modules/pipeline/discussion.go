package pipeline

import (
	"encoding/json"
	"strconv"
)

const arbiterPath = "/arbiter-conversations"

type stop struct {
	Task     string `json:"task"`
	Profile  string `json:"profile"`
	Attempt  string `json:"attempt"`
	Node     string `json:"node"`
	Stop     string `json:"stop"`
	Sequence int64  `json:"stageSequence"`
	Head     string `json:"stageHeadHash"`
}

type Capabilities struct {
	Status  string   `json:"status"`
	Message string   `json:"message"`
	Targets []Target `json:"targets"`
}

type Target struct {
	Node        string   `json:"node"`
	Label       string   `json:"label"`
	Kind        string   `json:"executorKind"`
	Accepts     bool     `json:"acceptsInstruction"`
	Retry       bool     `json:"canRetryUnchanged"`
	ResetNodes  []string `json:"resetNodes"`
	ResetLabels []string `json:"resetLabels"`
}

type Proposal struct {
	ID          string `json:"id"`
	Label       string `json:"label"`
	Kind        string `json:"kind"`
	Explanation string `json:"explanation"`
	Expected    string `json:"expectedResult"`
	Recommended bool   `json:"recommended"`
	Diagnosis   string `json:"diagnosticInstruction"`
	Action      struct {
		Kind        string `json:"kind"`
		Target      string `json:"targetNode"`
		Instruction string `json:"instruction"`
	} `json:"action"`
}

type Question struct {
	ID      string `json:"id"`
	Text    string `json:"text"`
	Options []struct {
		ID    string `json:"id"`
		Label string `json:"label"`
	} `json:"options"`
}

type Result struct {
	Summary   string     `json:"summary"`
	Technical string     `json:"technicalDetails"`
	Questions []Question `json:"questions"`
	Proposals []Proposal `json:"proposals"`
}

type Message struct {
	Author    string `json:"author"`
	Text      string `json:"text"`
	Status    string `json:"status"`
	CreatedAt string `json:"createdAt"`
}

type Discussion struct {
	ID          string       `json:"id"`
	State       string       `json:"state"`
	ReadOnly    bool         `json:"readOnly"`
	Decision    *int64       `json:"decisionRevision"`
	Messages    []Message    `json:"messages"`
	Result      *Result      `json:"result"`
	Caps        Capabilities `json:"capabilities"`
	Node        string       `json:"node"`
	LastOutcome string       `json:"lastOutcome"`
	LastError   string       `json:"lastError,omitempty"`
	ReadingID   string       `json:"readingId,omitempty"`
	NextReview  string       `json:"nextAutoReview,omitempty"`
	CanRetry    bool         `json:"canRetryRead,omitempty"`
	More        bool         `json:"hasMore"`
}

type conversationSnapshot struct {
	Discussion
	Identity      stop
	Revision      int64
	AfterSequence int64
	Operations    []struct {
		ID      string
		Kind    string
		Outcome string
		Error   string
	}
}

// При остановке курсор может уже покинуть узел. Автор исходного
// события приходит из проверенного сервером контекста того же журнала.
func (s stop) matches(q Query, h head) bool {
	m := h.Mobile
	return m != nil && m.State == "stopped" && m.Stop != nil && s.Stop == *m.Stop &&
		s.Task == q.Task && s.Profile == q.Profile && s.Attempt == q.Attempt &&
		s.Head == m.Head && s.Sequence == m.Sequence && symbolPattern.MatchString(s.Node)
}

// Простое открытие остановки не запускает модель и не создаёт диалог.
// Новый анализ появится только после подтверждения команды start.
func (c connection) context(h head) (stop, *Discussion, string) {
	var reply struct {
		Identity       json.RawMessage
		ConversationID string
		Capabilities   Capabilities
		State          string
		NextAutoReview string
		CanRetryRead   bool
	}
	if failure := c.get(c.path()+arbiterPath+"/current", &reply); failure != "" {
		return stop{}, nil, failure
	}
	var identity stop
	if !exact(reply.Identity, &identity) || !identity.matches(c.Query, h) {
		return stop{}, nil, "expired"
	}
	doc := &Discussion{
		ID:         reply.ConversationID,
		State:      reply.State,
		Caps:       reply.Capabilities,
		Node:       identity.Node,
		NextReview: reply.NextAutoReview,
		CanRetry:   reply.CanRetryRead,
	}
	if doc.ID == "" {
		return identity, doc, ""
	}
	if !conversationPattern.MatchString(doc.ID) {
		return stop{}, nil, "invalid"
	}
	return identity, doc, ""
}

// Страницы истории объединяем лишь в одной ревизии. Ограничиваем чтение,
// чтобы длинная история не блокировала сеть и отзывчивость интерфейса.
func (c connection) snapshot(id string) (*conversationSnapshot, string) {
	var doc conversationSnapshot
	for range 5 {
		var next conversationSnapshot
		after := strconv.FormatInt(doc.AfterSequence, 10)
		path := c.path() + arbiterPath + "/" + id + "?afterSequence=" + after
		if failure := c.get(path, &next); failure != "" {
			return nil, failure
		}
		owner := next.Identity
		if next.ID != id || owner.Task != c.Task || owner.Profile != c.Profile ||
			owner.Attempt != c.Attempt ||
			next.Decision == nil || !positiveOrZero(*next.Decision) || next.Messages == nil ||
			next.More && next.AfterSequence <= doc.AfterSequence {
			return nil, "invalid"
		}
		if doc.ID == "" {
			doc = next
		} else {
			if doc.Revision != next.Revision || doc.Identity != next.Identity {
				return nil, "expired"
			}
			doc.Messages = append(doc.Messages, next.Messages...)
			doc.AfterSequence = next.AfterSequence
			doc.More = next.More
		}
		if !doc.More {
			break
		}
	}

	doc.Node = doc.Identity.Node
	// Поле поступает в интерфейс только из последнего хода этой ревизии.
	// Применение решения и проверка ворот не являются читающим разбором.
	doc.ReadingID = ""
	if n := len(doc.Operations); n > 0 {
		last := doc.Operations[n-1]
		doc.LastOutcome = last.Outcome
		doc.LastError = last.Error
		if doc.State == "analyzing" && !doc.ReadOnly && last.Outcome == "running" &&
			(last.Kind == "start" || last.Kind == "discuss" || last.Kind == "diagnose") &&
			validText(last.ID, 500) {
			doc.ReadingID = last.ID
		}
	}
	return &doc, ""
}

// Имя конкретного диалога означает открытие истории. Даже если старая
// остановка похожа на текущую, из истории нельзя отправить решение.
func (c connection) discussion() Page {
	h, failure := c.verify()
	if failure != "" {
		return Page{Error: failure}
	}
	if c.Conversation != "" {
		if !conversationPattern.MatchString(c.Conversation) {
			return Page{Error: "invalid"}
		}
		doc, failure := c.snapshot(c.Conversation)
		if failure != "" {
			return Page{Error: failure}
		}
		doc.ReadOnly = true
		doc.ReadingID = ""
		return Page{Discussion: &doc.Discussion}
	}

	identity, current, failure := c.context(h)
	if failure != "" {
		return Page{Error: failure}
	}
	if current.ID == "" {
		return Page{Discussion: current}
	}
	doc, failure := c.snapshot(current.ID)
	if failure != "" {
		return Page{Error: failure}
	}
	if doc.Identity != identity || doc.State != current.State {
		return Page{Error: "expired"}
	}
	doc.Caps = current.Caps
	doc.NextReview = current.NextReview
	doc.CanRetry = current.CanRetry
	return Page{Discussion: &doc.Discussion}
}
