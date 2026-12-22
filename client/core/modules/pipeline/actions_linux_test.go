//go:build linux && !android

package pipeline

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"grigdesk.local/tools/client/core/internal/testserver"
)

// Повреждённая или неполная голова не должна превратиться
// в допустимую по значениям по умолчанию Go.
func TestIdentity(t *testing.T) {
	raw, _ := json.Marshal(gateHead())
	var target mobile
	if !exact(raw, &target) || !target.valid() {
		t.Fatal("Отклонена полная голова")
	}

	for _, bad := range []string{
		strings.Replace(string(raw), `"stop":null,`, "", 1),
		strings.Replace(string(raw), `"orchPid":0`, `"orchPid":null`, 1),
		strings.Replace(string(raw), `"sequence":31`, `"sequence":9007199254740992`, 1),
		strings.Replace(string(raw), `"sequence":31`, `"sequence":1,"extra":2`, 1),
		strings.Replace(string(raw), sampleHead, "broken", 1),
	} {
		if exact([]byte(bad), &target) && target.valid() {
			t.Errorf("Принята неверная голова %s", bad)
		}
	}
}

// На разведке нет обычного курсора. Ответ привязан к своей остановке
// и не порождает скрытого второго запроса запуска.
func TestAnswer(t *testing.T) {
	identity := prelude{
		Profile: sampleProfile,
		Attempt: sampleAttempt,
		Bootstrap: &visit{
			ID:    "b_22222222222222222222222222222222",
			Hash:  sampleHead,
			State: "waiting",
		},
	}
	received := make(chan payload, 2)
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case samplePath + "/mobile-state":
			response(t, w, payload{
				"identity": nil,
				"running":  false,
			})
		case samplePath + "/prelude-state":
			response(t, w, payload{
				"profile":  sampleProfile,
				"attempt":  sampleAttempt,
				"identity": identity,
				"terminal": nil,
				"running":  false,
			})
		case samplePath + "/graph":
			g := gateGraph()
			g["nodeOrigins"] = payload{"plan": payload{
				"scope":    "bootstrap",
				"originId": "scout",
			}}
			response(t, w, g)
		case samplePath + "/bootstrap-answer":
			var body payload
			if r.Method != "POST" || json.NewDecoder(r.Body).Decode(&body) != nil {
				t.Error("Нет тела ответа разведки")
			}
			received <- body
			response(t, w, payload{
				"ok":      true,
				"outcome": "recorded",
			})
		default:
			t.Error(r.URL)
		}
	})
	page := Handle(t.Context(), port, query("card"))
	if page.Error != "" || page.Card.Command != "answer" {
		t.Fatal(page)
	}
	q := query("answer")
	q.Revision = page.Card.Revision
	q.Text = "   "
	if reply := Handle(t.Context(), port, q); reply.Error != "invalid" {
		t.Fatal(reply)
	}
	q.Text = "Только текущий проект"
	if reply := Handle(t.Context(), port, q); reply.Notice != "pipeAnswered" || len(received) != 1 {
		t.Fatal(reply)
	}
	body := <-received
	if len(body) != 7 || body["answer"] != q.Text || body["visitId"] != identity.Bootstrap.ID ||
		body["stopHash"] != sampleHead || body["node"] != "scout" {
		t.Fatal(body)
	}
}

// Графу нельзя предоставлять право записи по статусу waiting без
// совпадения указателя журнала, а архив остаётся доступен для чтения.
func TestArchiveAndWrongGate(t *testing.T) {
	for _, archive := range []bool{false, true} {
		port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
			switch path {
			case samplePath + "/mobile-state":
				state := gateHead()
				plan := "plan"
				state.Node = &plan
				response(t, w, payload{
					"identity": state,
					"running":  false,
				})
			case samplePath + "/graph":
				g := gateGraph()
				g["readOnly"] = archive
				response(t, w, g)
			default:
				t.Error(path)
			}
		})

		page := Handle(t.Context(), port, query("card"))
		if page.Error != "" || page.Card.Command == "gate" || page.Card.ReadOnly != archive ||
			archive && page.Card.Command != "" {
			t.Fatal(page)
		}
		q := query("approve")
		q.Key = "GATE_PLAN"
		q.Revision = page.Card.Revision
		if reply := Handle(t.Context(), port, q); reply.Error == "" {
			t.Fatal(reply)
		}
	}
}

// Даже неизвестный итог движка не приводит к автоматической
// отправке второй команды. Текст ответа сервера не становится статусом.
func TestUnconfirmedStop(t *testing.T) {
	state := gateHead()
	state.State = "ready"
	state.PID = 34
	n := make(chan bool, 3)
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case samplePath + "/mobile-state":
			response(t, w, payload{
				"identity": state,
				"running":  true,
			})
		case samplePath + "/graph":
			g := gateGraph()
			g["daemonAlive"] = true
			response(t, w, g)
		case samplePath + "/stop":
			var body payload
			if r.Method != "POST" || json.NewDecoder(r.Body).Decode(&body) != nil ||
				len(body) != 1 || body["expectedMobile"] == nil {
				t.Error("Неверное подтверждение остановки")
			}
			n <- true
			w.WriteHeader(500)
			response(t, w, payload{"error": "private"})
		default:
			t.Error(r.URL)
		}
	})
	q := query("stop")
	q.Revision = head{
		Mobile:  &state,
		Running: true,
	}.revision(q.Task)
	if reply := Handle(t.Context(), port, q); reply.Error != "pipeUnconfirmed" || len(n) != 1 {
		t.Fatal(reply)
	}
}
