//go:build linux && !android

package pipeline

import (
	"encoding/json"
	"net/http"
	"testing"

	"grigdesk.local/tools/client/core/internal/testserver"
)

// Остановленный узел команды принимает только повтор. Явно выбранный
// пройденный агент того же маршрута может получить указание человека.
func TestRewind(t *testing.T) {
	h, _ := stopped()
	graph := gateGraph()
	graph["nodes"].(payload)["tests"] = []string{"code", "Сборка"}
	graph["keys"].(payload)["tests"] = "TESTS"
	graph["pos"].(payload)["tests"] = []int{120, 140}
	graph["statuses"].(payload)["tests"] = "stall"
	graph["nodeOrigins"].(payload)["tests"] = payload{
		"scope":      "route",
		"originId":   "tests",
		"executable": true,
	}
	graph["stall"] = payload{
		"node":       "tests",
		"arbitrable": true,
	}
	posts := make(chan payload, 4)
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case samplePath + "/mobile-state":
			response(t, w, payload{
				"identity": h.Mobile,
				"running":  false,
			})
		case samplePath + "/graph":
			response(t, w, graph)
		case samplePath + "/stage/TESTS/running", samplePath + "/stage/PLAN/running":
			var body payload
			if r.Method != "POST" || json.NewDecoder(r.Body).Decode(&body) != nil ||
				body["expectedMobile"] == nil {
				t.Error("Возврат без сверки этапа")
			}
			posts <- body

			key, node := "PLAN", "plan"
			if r.URL.Path == samplePath+"/stage/TESTS/running" {
				key, node = "TESTS", "tests"
			}
			response(t, w, payload{
				"ok":      true,
				"key":     key,
				"node":    node,
				"resumed": node == "plan",
			})
		default:
			t.Error(r.URL)
		}
	})

	page := Handle(t.Context(), port, query("card"))
	if page.Card == nil || page.Card.Command != "arbiter" || !page.Card.find("tests").Rewind ||
		!page.Card.find("plan").Rewind || page.Card.find("gate_plan").Rewind {
		t.Fatal(page)
	}

	q := query("goto")
	q.Revision = page.Card.Revision
	q.Key = "TESTS"
	q.Target = "tests"
	q.Text = "Проверить окружение"
	if got := Handle(t.Context(), port, q); got.Error != "expired" || len(posts) != 0 {
		t.Fatal(got)
	}
	q.Target = "plan"
	if got := Handle(t.Context(), port, q); got.Error != "expired" || len(posts) != 0 {
		t.Fatal(got)
	}

	q.Key = "PLAN"
	if got := Handle(t.Context(), port, q); got.Notice != "pipeResumed" || len(posts) != 1 {
		t.Fatal(got)
	}
	if body := <-posts; body["comment"] != q.Text {
		t.Fatal("Потерян комментарий")
	}

	q.Key = "TESTS"
	q.Target = "tests"
	q.Text = ""
	if got := Handle(t.Context(), port, q); got.Notice != "pipeSavedPaused" || len(posts) != 1 {
		t.Fatal(got)
	}
	if body := <-posts; len(body) != 1 {
		t.Fatal("Повтор команды содержит лишние поля")
	}

	card := page.Card
	card.bind(sampleTask, head{Prelude: &prelude{}})
	if card.find("plan").Rewind || card.find("tests").Rewind {
		t.Fatal("Подготовка разрешила возврат на основной маршрут")
	}
}

// Номер задачи переживает несколько попыток. Переход на новый запуск
// не должен оставлять пригодным старый документ или его подтверждение.
func TestStaleAttempt(t *testing.T) {
	original := gateHead()
	other := original
	other.Attempt = "a_22222222222222222222222222222222"
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		switch path {
		case samplePath + "/mobile-state":
			response(t, w, payload{
				"identity": other,
				"running":  false,
			})
		case samplePath + "/graph":
			response(t, w, gateGraph())
		case samplePath + "/doc/plan":
			response(t, w, payload{"text": "Материал другой попытки"})
		default:
			t.Error(path)
		}
	})

	for _, kind := range []string{"card", "document", "approve"} {
		q := query(kind)
		q.Revision = head{Mobile: &original}.revision(q.Task)
		q.Key = "GATE_PLAN"
		q.Document = "plan"
		q.Basis = basisHash("Прежний план")
		if got := Handle(t.Context(), port, q); got.Error != "expired" || got.Card != nil || got.Text != "" {
			t.Fatalf("%s: %+v", kind, got)
		}
	}
}
