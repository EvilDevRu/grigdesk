//go:build linux && !android

package pipeline

import (
	"encoding/json"
	"net/http"
	"reflect"
	"regexp"
	"testing"

	"grigdesk.local/tools/client/core/internal/testserver"
)

const conversationID = "c_11111111111111111111111111111111"
const dialoguePath = samplePath + arbiterPath
const currentPath = dialoguePath + "/current"
const snapshotPath = dialoguePath + "/" + conversationID

// Указатель движка на остановке может быть пустым. Узел для разбора
// берётся из события, принадлежащего той же паре sequence/hash.
func stopped() (head, stop) {
	reason := "limit"
	m := gateHead()
	m.State = "stopped"
	m.Node = nil
	m.Stop = &reason

	return head{Mobile: &m}, stop{
		Task:     sampleTask,
		Profile:  sampleProfile,
		Attempt:  sampleAttempt,
		Node:     "tests",
		Stop:     reason,
		Sequence: m.Sequence,
		Head:     m.Head,
	}
}

func targets() Capabilities {
	return Capabilities{
		Status: "supported",
		Targets: []Target{
			{
				Node:       "plan",
				Kind:       "agent",
				Accepts:    true,
				ResetNodes: []string{"tests"},
			},
			{
				Node:  "tests",
				Kind:  "command",
				Retry: true,
			},
		},
	}
}

func currentDecision(identity stop) payload {
	return payload{
		"identity":       identity,
		"conversationId": conversationID,
		"state":          "awaiting_user",
		"capabilities":   targets(),
	}
}

// Журнал читается постранично, при открытии истории нельзя применить
// решение даже для совпадающего адреса текущей остановки.
func TestConversation(t *testing.T) {
	h, identity := stopped()
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		switch path {
		case samplePath + "/mobile-state":
			response(t, w, payload{
				"identity": h.Mobile,
				"running":  false,
			})
		case currentPath:
			response(t, w, currentDecision(identity))
		case snapshotPath + "?afterSequence=0", snapshotPath + "?afterSequence=1":
			first := path == snapshotPath+"?afterSequence=0"
			message := Message{
				Author: "node",
				Text:   "Проверка суммы",
			}
			sequence := 1
			if !first {
				message.Author = "arbiter"
				message.Text = "Формат"
				sequence++
			}

			response(t, w, payload{
				"id":               conversationID,
				"identity":         identity,
				"revision":         7,
				"state":            "awaiting_user",
				"decisionRevision": 3,
				"readOnly":         false,
				"afterSequence":    sequence,
				"hasMore":          first,
				"messages":         []Message{message},
				"operations":       []payload{{"outcome": "completed"}},
			})
		default:
			t.Error(path)
		}
	})
	q := query("discussion")
	q.Revision = h.revision(sampleTask)
	page := Handle(t.Context(), port, q)
	d := page.Discussion
	if page.Error != "" || d == nil || d.ID != conversationID || d.Node != "tests" || d.ReadOnly || d.More ||
		len(d.Messages) != 2 || d.Messages[1].Author != "arbiter" || d.LastOutcome != "completed" ||
		len(d.Caps.Targets) != 2 || d.Decision == nil || *d.Decision != 3 {
		t.Fatal(page.Error, d)
	}

	q.Conversation = conversationID
	page = Handle(t.Context(), port, q)
	if page.Error != "" || !page.Discussion.ReadOnly {
		t.Fatal("История допускает запись")
	}
	q.Conversation = "../current"
	if got := Handle(t.Context(), port, q); got.Error != "invalid" {
		t.Fatal(got)
	}
}

type intentCase struct {
	request  Query
	suffix   string
	kind     string
	expected payload
}

// Не подставляем указание арбитра в текст обсуждения или в повтор
// команды. Проверяем весь набор полей, включая отсутствие лишних.
func examplesOfIntents() []intentCase {
	return []intentCase{
		{
			request:  Query{Kind: "start"},
			kind:     "start",
			expected: payload{},
		},
		{
			request: Query{
				Kind: "discuss",
				Text: "Примени это",
			},
			suffix:   "/messages",
			kind:     "discuss",
			expected: payload{"text": "Примени это"},
		},
		{
			request: Query{
				Kind:     "discuss",
				Question: "choice",
				Option:   "two",
			},
			suffix: "/messages",
			kind:   "discuss",
			expected: payload{
				"questionId": "choice",
				"optionId":   "two",
			},
		},
		{
			request: Query{
				Kind:     "diagnose",
				Proposal: "addition",
			},
			suffix:   "/diagnose",
			kind:     "diagnose",
			expected: payload{"proposalId": "addition"},
		},
		{
			request: Query{
				Kind:     "apply",
				Proposal: "back",
			},
			suffix:   "/apply",
			kind:     "apply",
			expected: payload{"proposalId": "back"},
		},
		{
			request: Query{
				Kind:   "custom",
				Target: "plan",
				Text:   "Учти локаль",
			},
			suffix: "/apply",
			kind:   "apply",
			expected: payload{
				"customAction": payload{
					"kind":        "return_to_node",
					"targetNode":  "plan",
					"instruction": "Учти локаль",
				},
			},
		},
		{
			request: Query{
				Kind:   "retry",
				Target: "tests",
			},
			suffix: "/apply",
			kind:   "apply",
			expected: payload{
				"customAction": payload{
					"kind":       "retry_command",
					"targetNode": "tests",
				},
			},
		},
	}
}

// Имитация HTTP подтверждает приём операции, но не её завершение.
// Перед каждой отправкой заново читаются граф и действующая остановка.
func TestArbiterRequests(t *testing.T) {
	for _, test := range examplesOfIntents() {
		t.Run(test.request.Kind, func(t *testing.T) {
			h, identity := stopped()
			q := test.request
			q.Profile, q.Task, q.Attempt = sampleProfile, sampleTask, sampleAttempt
			q.Revision = h.revision(sampleTask)
			address := dialoguePath
			if q.Kind != "start" {
				v := int64(3)
				q.Decision = &v
				q.Conversation = conversationID
				test.expected["decisionRevision"] = v
				address = snapshotPath + test.suffix
			}

			test.expected["expectedStop"] = identity
			posted := make(chan payload, 2)
			port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case samplePath + "/mobile-state":
					response(t, w, payload{
						"identity": h.Mobile,
						"running":  false,
					})
				case samplePath + "/graph":
					g := gateGraph()
					g["stall"] = payload{
						"stage":      "TESTS",
						"arbitrable": true,
					}
					response(t, w, g)
				case currentPath:
					doc := currentDecision(identity)
					if q.Kind == "start" {
						doc["conversationId"] = nil
						doc["state"] = "idle"
					}
					response(t, w, doc)
				case address:
					var body payload
					if r.Method != "POST" || json.NewDecoder(r.Body).Decode(&body) != nil {
						t.Error("Нет тела команды")
					}
					posted <- body
					w.WriteHeader(http.StatusAccepted)
					response(t, w, payload{
						"operationId":    "one",
						"conversationId": conversationID,
						"operation": payload{
							"requestId": body["requestId"],
							"id":        "one",
							"kind":      test.kind,
							"outcome":   "running",
						},
					})
				default:
					t.Error(r.Method, r.URL)
				}
			})
			got := Handle(t.Context(), port, q)
			if got.Notice != "pipeQueued" || len(posted) != 1 {
				t.Fatal(got)
			}

			body := <-posted
			const pattern = `^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`
			uuid := regexp.MustCompile(pattern)
			if id, ok := body["requestId"].(string); !ok || !uuid.MatchString(id) {
				t.Fatal("Неверный номер подтверждения")
			}
			delete(body, "requestId")
			encoded, err := json.Marshal(test.expected)
			var expected payload
			if err != nil || json.Unmarshal(encoded, &expected) != nil || !reflect.DeepEqual(expected, body) {
				t.Fatalf("Команда %v, ожидалась %v", body, expected)
			}
		})
	}
}

// Пустой диалог не даёт применить старое предложение. Отказ поддержки
// закрывает возврат, сохраняя возможность обсуждения.
func TestArbiterAdmission(t *testing.T) {
	h, s := stopped()
	c := query("apply")
	c.Revision = h.revision(c.Task)
	stale := s
	stale.Sequence++
	if stale.matches(c, h) {
		t.Fatal("Остановка относится к другому событию")
	}

	decision := int64(3)
	c.Decision = &decision
	c.Proposal = "fix"
	c.Conversation = conversationID
	if suffix, _ := c.intentBody(s, Capabilities{}); suffix != "" {
		t.Fatal(suffix)
	}
	c.Kind = "retry"
	c.Target = "plan"
	if suffix, _ := c.intentBody(s, targets()); suffix != "" {
		t.Fatal("Агенту разрешён повтор команды")
	}

	c.Kind = "custom"
	c.Target = "tests"
	c.Text = "изменить"
	if suffix, _ := c.intentBody(s, targets()); suffix != "" {
		t.Fatal("Команда получила указание")
	}
	c.Kind = "retry"
	if c.validCommand() {
		t.Fatal("В повторе разрешён текст")
	}
	c.Text = ""
	if !c.validCommand() {
		t.Fatal("Повтор команды без текста отклонён")
	}
	ack := confirmation{
		OperationID:    "one",
		ConversationID: conversationID,
	}
	ack.Operation.ID = "one"
	ack.Operation.RequestID = "test"
	ack.Operation.Kind = "discuss"
	ack.Operation.Outcome = "running"
	command := mutation{body: payload{"requestId": "test"}}
	if result := c.receipt(command, ack); result.Error != "pipeUnconfirmed" {
		t.Fatal("Принята квитанция обсуждения вместо повтора")
	}
}
