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

// При остановке без сдачи курсор не называет узел. Карточка открывает
// разбор по признаку сервера, даже если у агента нет вердикта.
func TestArbiterExhaustedCard(t *testing.T) {
	h, _ := stopped()
	reason := "human"
	h.Mobile.Stop = &reason

	for _, allowed := range []bool{false, true} {
		card := Card{Stall: &Stall{Node: "plan", Arbitrable: allowed}}
		card.bind(sampleTask, h)

		if (card.Command == "arbiter") != allowed {
			t.Fatalf("доступность разбора %t, получена команда %q", allowed, card.Command)
		}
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
				Kind:         "start",
				Conversation: conversationID,
			},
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
			if q.Kind != "start" || q.Conversation != "" {
				v := int64(3)
				q.Decision = &v
				q.Conversation = conversationID
				test.expected["decisionRevision"] = v
			}
			if q.Kind != "start" {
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
					if q.Kind == "start" && q.Conversation != "" {
						doc["state"] = "interrupted"
						doc["canRetryRead"] = true
					} else if q.Kind == "start" {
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

// Для автоматического повтора переиспользуем только снимок текущей попытки и срок.
// Истёкшая команда не должна запускать обычный ручной разбор или снимать другую задержку.
func TestArbiterRetryAuto(t *testing.T) {
	h, _ := stopped()
	q := query("retryAuto")
	q.Revision = h.revision(q.Task)
	q.RetryUntil = 1800000000123
	retry := &ArbiterRetry{Reason: "runtime", Until: q.RetryUntil, CanRetryNow: true}
	card := &Card{
		Command: "arbiter",
		Stall:   &Stall{ArbiterRetry: retry},
	}

	got := q.command(card, h)
	want := payload{"expectedMobile": h.Mobile, "retryUntil": q.RetryUntil}
	if !q.validCommand() || got.suffix != arbiterPath+"/retry" || !reflect.DeepEqual(got.body, want) {
		t.Fatal(got)
	}
	if page := q.receipt(got, confirmation{OK: true, Outcome: "scheduled"}); page.Notice != "pipeAutoQueued" {
		t.Fatal(page)
	}
	if page := q.receipt(got, confirmation{OK: true}); page.Error != "pipeUnconfirmed" {
		t.Fatal(page)
	}
	q.Kind = "rebind"
	binding := q.command(card, h)
	if !q.validCommand() || binding.suffix != "/runtime-rebind" || !reflect.DeepEqual(binding.body, want) {
		t.Fatal(binding)
	}
	ack := confirmation{OK: true, ArbiterPrepared: true}
	if page := q.receipt(binding, ack); page.Notice != "pipeArbiterRebound" {
		t.Fatal(page)
	}
	// Снятие закрепления без автоматического решения — штатный итог, не ошибка.
	unpinned := confirmation{OK: true}
	if page := q.receipt(binding, unpinned); page.Notice != "pipeRebindUnpinned" || page.Error != "" {
		t.Fatal(page)
	}
	failed := confirmation{OK: true, ArbiterPreparationFailed: true}
	if page := q.receipt(binding, failed); page.Error != "pipeRebindPending" {
		t.Fatal(page)
	}
	retry.Reason = "model"
	if q.command(card, h).suffix != "" {
		t.Error("Отказ выбора модели не должен предлагать смену движка")
	}
	q.Kind = "retryAuto"
	retry.CanRetryNow = false
	if q.command(card, h).suffix != "" {
		t.Error("Нельзя снимать ограничение провайдера")
	}
	retry.CanRetryNow = true
	retry.Until++
	if q.command(card, h).suffix != "" {
		t.Error("Отсрочка уже изменилась")
	}
	q.Proposal = "old"
	if q.validCommand() {
		t.Error("Досрочный разбор не принимает предложения")
	}
}

// Ворота сохраняют ручную приёмку и не превращаются в остановку.
// Повтор проверки не содержит решения о приёмке или команды запуска.
func TestArbiterRetryGate(t *testing.T) {
	m := gateHead()
	h := head{Mobile: &m}
	q := query("retryAuto")
	q.Revision = h.revision(q.Task)
	q.RetryUntil = 1800000000123
	graphBody := gateGraph()
	graphBody["arbiterGate"] = payload{
		"document": "plan",
		"started":  false,
		"arbiterRetry": payload{
			"reason":      "runtime",
			"until":       q.RetryUntil,
			"canRetryNow": true,
		},
	}
	data, err := json.Marshal(graphBody)
	var g graph
	if err != nil || json.Unmarshal(data, &g) != nil {
		t.Fatal("Граф ворот недоступен")
	}
	card := g.project(0)
	card.bind(q.Task, h)
	if card.Command != "gate" || card.Stall != nil {
		t.Fatal(card)
	}
	want := payload{"expectedMobile": h.Mobile, "retryUntil": q.RetryUntil}
	got := q.command(card, h)
	if got.suffix != arbiterPath+"/retry" || !reflect.DeepEqual(got.body, want) {
		t.Fatal(got)
	}
	q.Kind = "rebind"
	got = q.command(card, h)
	if got.suffix != "/runtime-rebind" || !reflect.DeepEqual(got.body, want) {
		t.Fatal(got)
	}
	m.State = "ready"
	if q.command(card, h).suffix != "" {
		t.Fatal("Снятые с паузы ворота не допускают перепривязку")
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
	c.Kind = "start"
	if c.validCommand() {
		t.Fatal("У повтора разбора остались цель и предложение")
	}
	c.Kind = "retry"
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

// Подтверждение человека относится к одному читающему ходу, даже если
// в том же диалоге уже начался новый разбор прежней остановки.
func TestStopArbiterRead(t *testing.T) {
	h, identity := stopped()
	for _, tc := range []struct {
		name, kind, id, result, want string
	}{
		{"manual", "start", "first", "stopped", "pipeReviewStopped"},
		{"reply", "discuss", "first", "not_running", "pipeReviewEnded"},
		{"replaced", "start", "second", "", "expired"},
		{"applying", "apply", "first", "", "expired"},
		{"unconfirmed", "diagnose", "first", "unknown", "pipeUnconfirmed"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case samplePath + "/mobile-state":
					response(t, w, payload{"identity": h.Mobile, "running": false})
				case samplePath + "/graph":
					graph := gateGraph()
					graph["stall"] = payload{"stage": "TESTS", "arbitrable": true}
					response(t, w, graph)
				case currentPath:
					current := currentDecision(identity)
					current["state"] = "analyzing"
					response(t, w, current)
				case snapshotPath:
					response(t, w, payload{
						"id":               conversationID,
						"identity":         identity,
						"revision":         7,
						"state":            "analyzing",
						"decisionRevision": 3,
						"messages":         []Message{},
						"operations": []payload{{
							"id":      tc.id,
							"kind":    tc.kind,
							"outcome": "running",
						}},
					})
				case dialoguePath + "/stop":
					var body payload
					if tc.result == "" || r.Method != "POST" || json.NewDecoder(r.Body).Decode(&body) != nil ||
						!reflect.DeepEqual(body, payload{"operationId": "first"}) {
						t.Errorf("неверная остановка %v", body)
					}
					response(t, w, payload{"ok": true, "outcome": tc.result})
				default:
					t.Error(r.URL.Path)
				}
			})

			q := query("discussion")
			q.Revision = h.revision(sampleTask)
			page := Handle(t.Context(), port, q)
			if page.Discussion == nil || (page.Discussion.ReadingID == "first") != (tc.result != "") {
				t.Fatalf("ход недоступен или подменён %+v", page)
			}

			q.Kind = "stopArbiter"
			q.Conversation = conversationID
			q.OperationID = "first"
			page = Handle(t.Context(), port, q)
			if page.Error+page.Notice != tc.want {
				t.Fatalf("получено %+v, ожидалось %s", page, tc.want)
			}
		})
	}
}
