//go:build linux && !android

package pipeline

import (
	"encoding/json"
	"io"
	"maps"
	"net/http"
	"strings"
	"testing"

	"grigdesk.local/tools/client/core/internal/testserver"
)

const sampleTask = "9007199254740993123"
const samplePath = "/api/tasks/" + sampleTask
const sampleAttempt = "a_11111111111111111111111111111111"
const sampleHead = "0000000000000000000000000000000000000000000000000000000000000000"
const sampleProfile = "example"

func query(kind string) Query {
	return Query{
		Task:    sampleTask,
		Profile: sampleProfile,
		Attempt: sampleAttempt,
		Kind:    kind,
	}
}

func gateHead() mobile {
	node := "gate_plan"
	return mobile{
		Profile:  sampleProfile,
		Attempt:  sampleAttempt,
		State:    "paused",
		Node:     &node,
		Sequence: 31,
		Head:     sampleHead,
	}
}

func gateGraph() payload {
	return payload{
		"task":     sampleTask,
		"profile":  sampleProfile,
		"route":    "custom",
		"readOnly": false,
		"nodes": payload{
			"plan":      []string{"agent", "Первый"},
			"gate_plan": []string{"human", "Второй"},
		},
		"pos": payload{
			"plan":      []int{40, 140},
			"gate_plan": []int{240, 140},
		},
		"keys": payload{
			"plan":      "PLAN",
			"gate_plan": "GATE_PLAN",
		},
		"statuses": payload{
			"plan":      "done",
			"gate_plan": "wait",
		},
		"edges": [][]string{
			{"plan", "gate_plan", "", "plain", "h"},
			{"gate_plan", "plan", "reject", "fail", "arc_up"},
		},
		"loops": payload{"gate_plan": 2},
		"nodeOrigins": payload{
			"plan": payload{
				"scope":      "route",
				"originId":   "plan",
				"executable": true,
			},
		},
		"progress": payload{"current": "gate_plan"},
	}
}

func response(t *testing.T, w http.ResponseWriter, value any) {
	t.Helper()
	if err := json.NewEncoder(w).Encode(value); err != nil {
		t.Error(err)
	}
}

// Числовой ID больше диапазона JavaScript не округляется. В списке
// нет чужих служебных полей, а состояние этапа не перекрывает terminal.
func TestQueue(t *testing.T) {
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		if path != "/api/tasks" {
			t.Error(path)
		}
		io.WriteString(w, `{"tasks":[
            {"task":9007199254740993123,"profile":"demo","stages":["PLAN","GATE_PLAN"],
            "stageMap":{"PLAN":{"status":"done"},"GATE_PLAN":{"status":"waiting"}},
            "registry":{"secret":"private"}},
            {"task":"12","result":"recovered","daemonAlive":true,"silence":{"sec":65,"stage":"TESTS"}},
            {"task":"9","daemonAlive":true,"result":"completed"},
            {"task":"4","stall":{"stage":"CHECK","title":"Проверка"}},
            {"task":"5","held":true},
            {"task":"6","holdPending":true},
            {"task":"7","result":"human-rewind","manualStop":"stopped"},
            {"task":"8","bootstrapStop":{"state":"waiting"}},
            {"task":"13","manualStop":"stopping","daemonAlive":true},
            {"task":"14","readOnly":true,"stages":["PLAN"],"stageMap":{"PLAN":{"status":"running"}}},
            {"task":"15","bootstrapStop":{"state":"answered"}},
            {"task":"16","stages":["GATE_PLAN"],"stageMap":{"GATE_PLAN":{"status":"wait"}}},
            {"task":"17","stages":["TESTS"],"stageMap":{"TESTS":{"status":"failed"}}},
            {"task":"18","result":"abandoned"},
            {"task":"19","manualStop":"unconfirmed","daemonAlive":true},
            {"task":"20","manualStop":"unconfirmed","daemonAlive":false}
        ],"silenceWindow":60}`)
	})
	page := Handle(t.Context(), port, query("list"))
	want := []string{
		"waiting", "running", "completed", "stopped", "held", "preparing", "stopped", "question",
		"stopping", "archived", "answered", "waiting", "paused", "abandoned", "unconfirmed", "unconfirmed",
	}
	if page.Error != "" || len(page.Rows) != len(want) || page.Rows[0].ID != sampleTask ||
		page.Rows[0].Stage != "GATE_PLAN" || !page.Rows[1].Silent {
		t.Fatal(page)
	}
	for i, state := range want {
		row := page.Rows[i]
		closed := state == "completed" || state == "abandoned"
		if row.State != state || row.Terminal != closed {
			t.Errorf("Задача %s: состояние %s, признак завершения %t", row.ID, row.State, row.Terminal)
		}
	}
	if page.Rows[9].Group != "finished" || page.Rows[12].Stage != "TESTS" {
		t.Fatal("Архив или последний сбой потеряны")
	}
	if page.Rows[14].Group != "running" || page.Rows[15].Group != "stopped" {
		t.Fatal("При неподтверждённой остановке группу определяет признак работы")
	}

	counts := Handle(t.Context(), port, Query{Kind: "counts"})
	wantCounts := map[string]int{
		"running":  4,
		"waiting":  5,
		"stopped":  4,
		"finished": 3,
	}
	if !maps.Equal(page.Counts, wantCounts) || !maps.Equal(counts.Counts, wantCounts) ||
		counts.Error != "" || counts.Rows != nil || counts.Activity != nil {
		t.Fatal("Сводка окна не совпала с группами очереди", page.Counts, counts)
	}

	raw, _ := json.Marshal(page)
	if strings.Contains(string(raw), "private") {
		t.Fatal("Поле реестра попало в ответ")
	}
}

// Нули нужны у всех четырёх групп, даже когда в ответе нет строк.
// Иначе нельзя отличить пустую очередь от ошибки запроса.
func TestEmptyQueueCounts(t *testing.T) {
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		io.WriteString(w, `{"tasks":[]}`)
	})
	page := Handle(t.Context(), port, Query{Kind: "counts"})
	empty := map[string]int{
		"running":  0,
		"waiting":  0,
		"stopped":  0,
		"finished": 0,
	}

	if page.Error != "" || !maps.Equal(page.Counts, empty) {
		t.Fatal(page)
	}
}

// При некорректном или повторном номере отбрасываем даже те строки,
// которые уже успели посчитать к моменту обнаружения ошибки.
func TestQueueCountsUnavailable(t *testing.T) {
	for _, body := range []string{
		`{}`,
		`{"tasks":[{"task":1},{"task":1}]}`,
		`{"tasks":[{"task":1},{"task":"bad"}]}`,
	} {
		port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
			io.WriteString(w, body)
		})
		page := Handle(t.Context(), port, Query{Kind: "counts"})

		if page.Error != "invalid" || page.Counts != nil {
			t.Fatal(page)
		}
	}
}

// Доска получает только открытые попытки с подтверждённым владельцем.
// Номер больше точности JS остаётся частью строкового ключа без округления.
func TestTaskActivity(t *testing.T) {
	source := "atlas@" + strings.Repeat("a", 64)
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		if path != "/api/tasks?sources=1" {
			t.Error(path)
		}
		io.WriteString(w, strings.ReplaceAll(`{"sourcesVersion":1,"silenceWindow":60,"tasks":[
			{"task":9007199254740993123,"source":"OWNER","daemonAlive":true,
			 "silence":{"sec":61,"stage":"TESTS"},"title":"private"},
			{"task":"11","daemonAlive":true},
			{"task":"12","source":"OWNER","readOnly":true},
			{"task":"13","source":"OWNER","result":"completed","daemonAlive":true},
			{"task":"14","source":"OWNER","stages":["GATE_PLAN"],"stageMap":{"GATE_PLAN":{"status":"wait"}}},
			{"task":"15","source":"OWNER","result":"human-rewind","manualStop":"stopped"},
			{"task":"16","source":"OWNER","daemonAlive":true,"manualStop":"unconfirmed"}
		]}`, "OWNER", source))
	})

	page := Handle(t.Context(), port, Query{Kind: "activity"})
	active := page.Activity[source+":"+sampleTask]

	if page.Error != "" || len(page.Activity) != 4 || len(page.Rows) != 0 ||
		active.State != "running" || active.Stage != "TESTS" || !active.Silent ||
		page.Activity[source+":14"].Group != "waiting" || page.Activity[source+":15"].Group != "stopped" {
		t.Fatal(page)
	}
	if stop := page.Activity[source+":16"]; stop.Group != "running" || stop.State != "unconfirmed" {
		t.Fatal("На доске потерян исход остановки работающей попытки", stop)
	}
	if page.Counts["running"] != 3 || page.Counts["waiting"] != 1 ||
		page.Counts["stopped"] != 1 || page.Counts["finished"] != 2 {
		t.Fatal("Сводка доски должна учитывать и задачи без источника", page.Counts)
	}
}

// Даже одноимённый источник без версии контракта не считается подтверждением.
// Неоднозначный снимок нельзя частично применить к уже открытым карточкам.
func TestInvalidTaskActivity(t *testing.T) {
	for _, body := range []string{
		`{"tasks":[{"task":1,"source":"owner"}]}`,
		`{"sourcesVersion":2,"tasks":[]}`,
		`{"sourcesVersion":1,"tasks":[{"task":1,"source":"a"},{"task":1,"source":"b"}]}`,
	} {
		port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
			io.WriteString(w, body)
		})
		page := Handle(t.Context(), port, Query{Kind: "activity"})

		if page.Error != "invalid" || len(page.Activity) != 0 {
			t.Fatal(page)
		}
	}
}

// Время создания каталога исполнителя может содержать доли миллисекунды.
// Карточка работающего этапа должна передать в Qt исходное значение или null.
func TestRunningCardTiming(t *testing.T) {
	for _, since := range []string{"1700000000000.25", "1700000000000", "null"} {
		var data graph
		err := json.Unmarshal([]byte(`{
			"daemonAlive": true, "timing": {"workSec": 5, "runningSinceMs": `+since+`},
			"nodes": {"plan": ["agent"]}, "pos": {"plan": [0, 0]},
			"statuses": {"plan": "run"}, "edges": []
		}`), &data)
		if err != nil {
			t.Fatal(err)
		}

		card := data.project(0)
		if card == nil || !card.Live || card.Timing == nil {
			t.Fatalf("Нет времени на карточке работающего этапа при runningSinceMs=%s", since)
		}
		got, err := json.Marshal(card.Timing.RunningSinceMs)
		if err != nil || string(got) != since {
			t.Fatalf("Начало этапа %s, ожидалось %s, ошибка %v", got, since, err)
		}
	}
}

// Доступна только команда к прочитанной голове и её документу. Проверка
// охватывает ключ, метод, Origin и отдельный результат продолжения.
func TestGate(t *testing.T) {
	head := gateHead()
	const text = "План <a>&\n\\u2028\u2028\u2029"
	posts := make(chan payload, 2)
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case samplePath + "/mobile-state":
			response(t, w, payload{
				"identity": head,
				"running":  false,
			})
		case samplePath + "/graph":
			response(t, w, gateGraph())
		case samplePath + "/doc/plan":
			response(t, w, payload{"text": text})
		case samplePath + "/gate/GATE_PLAN/approve":
			if r.Method != "POST" || r.Header.Get("Origin") != "http://"+r.Host {
				t.Error("Неверная сессия решения")
			}
			var body payload
			if json.NewDecoder(r.Body).Decode(&body) != nil {
				t.Error("Нет тела команды")
			}
			posts <- body
			response(t, w, payload{
				"ok":      true,
				"key":     "GATE_PLAN",
				"value":   "approved",
				"resumed": false,
			})
		default:
			t.Error(r.URL)
		}
	})

	page := Handle(t.Context(), port, query("card"))
	if page.Error != "" || page.Card.Command != "gate" || page.Card.Current != "gate_plan" ||
		page.Card.Edges[1].Count != 2 || !page.Card.find("plan").Rewind {
		t.Fatal(page.Error, page.Card)
	}
	q := query("document")
	q.Revision = page.Card.Revision
	q.Document = "plan"
	doc := Handle(t.Context(), port, q)
	if doc.Text != text || doc.Basis != digest("\"План <a>&\\n\\\\u2028\u2028\u2029\"") {
		t.Fatal(doc)
	}

	q.Kind = "approve"
	q.Key = "GATE_PLAN"
	q.Basis = doc.Basis
	if reply := Handle(t.Context(), port, q); reply.Notice != "pipeSavedPaused" || len(posts) != 1 {
		t.Fatal(reply)
	}
	body := <-posts
	raw, _ := json.Marshal(body["expectedMobile"])
	var actual mobile
	basis := body["expectedBasis"].(map[string]any)
	if len(body) != 2 || !exact(raw, &actual) || actual.Sequence != 31 ||
		basis["name"] != "plan" || basis["hash"] != doc.Basis {
		t.Fatal(body)
	}

	q.Text = "Не отправлять"
	if reply := Handle(t.Context(), port, q); reply.Error != "invalid" || len(posts) != 0 {
		t.Fatal(reply)
	}
}

// Пока человек читает план, тот же узел может посетиться повторно.
// Тогда новый снимок нельзя незаметно приложить к старому решению.
func TestChangedHead(t *testing.T) {
	first := gateHead()
	before := head{Mobile: &first}
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		if path != samplePath+"/mobile-state" {
			t.Error(path)
		}
		next := first
		next.Sequence++
		response(t, w, payload{
			"identity": next,
			"running":  false,
		})
	})
	q := query("reject")
	q.Key = "GATE_PLAN"
	q.Text = "Перепроверить"
	q.Document = "plan"
	q.Basis = basisHash("")
	q.Revision = before.revision(q.Task)
	if page := Handle(t.Context(), port, q); page.Error != "expired" {
		t.Fatal(page)
	}
}

// Безопасная проекция отбрасывает пути рабочей копии и протокол
// команды профиля. Пустая и сломанная выдачи различаются.
func TestMaterials(t *testing.T) {
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		switch path {
		case samplePath + "/diff":
			io.WriteString(w, `{"repos":[{"name":"web","path":"private","branch":"feature",
                "files":[{"path":"file","oldContent":"aa\n","newContent":"bb\n","add":1,"del":1},
                {"path":"picture","binary":true,"oldContent":"private"}]},
                {"name":"db","error":"private","files":[]}]}`)
		case samplePath + "/activity":
			io.WriteString(w, `{"tail":[{"event":"step","ts":"12:32:10"}],
                "live":{"actions":[{"type":"tool","text":"read","input":"private"}]}}`)
		default:
			t.Error(path)
		}
	})
	diff := Handle(t.Context(), port, query("changes"))
	log := Handle(t.Context(), port, query("journal"))
	if diff.Changes == nil || len(diff.Changes.Failed) != 1 || len(diff.Changes.Files[0].Blocks) != 1 ||
		diff.Changes.Add != 1 || log.Journal == nil || log.Journal.Live.Actions[0].Text != "read" {
		t.Fatal(diff, log)
	}
	raw, _ := json.Marshal([]Page{diff, log})
	if strings.Contains(string(raw), "private") {
		t.Fatal("В ответ попали лишние данные")
	}
}
