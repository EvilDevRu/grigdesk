//go:build linux && !android

package application

import (
	"io"
	"net/http"
	"testing"

	"grigdesk.local/tools/client/core/internal/testserver"
)

// В окне видны активные и фоновые чаты, отдельные сообщения очереди
// и только живые доступные для остановки попытки.
func TestExitInspection(t *testing.T) {
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/chat/active":
			io.WriteString(w, `{"active":[{"chatKey":"a","runId":"first","snapshot":{"providerId":"codex"}},
				{"chatKey":"b","runId":"second","source":"background"}],"queued":[{"chatKey":"a","turnId":"q"}]}`)
		case "/api/chat/store/changes":
			io.WriteString(w, `{"sessions":[{"id":"a","title":"Чат"}]}`)
		case "/api/tasks":
			io.WriteString(w, `{"tasks":[{"task":12,"daemonAlive":true,"attempt":"one"},
				{"task":13,"daemonAlive":false},{"task":14,"daemonAlive":true,"readOnly":true}]}`)
		default:
			t.Error(r.URL)
		}
	})

	rows, failure := exitWork(t.Context(), port)
	if failure != "" || len(rows) != 4 || rows[0].Detail != "codex" || rows[1].Kind != "background" ||
		rows[2].Title != "Чат" || rows[2].Kind != "queued" || rows[3].task.Task != "12" {
		t.Fatal(rows, failure)
	}
	if addedWork(rows, rows[:2]) || !addedWork(rows[:2], rows) {
		t.Fatal("Не обнаружена смена состава")
	}
}

// Порт, переданный окном, не даёт прав на запущенную отдельно службу.
// Без своего процесса не должно быть ни опроса, ни Stop.
func TestExitExternal(t *testing.T) {
	port := testserver.ReadOnly(t, func(_ http.ResponseWriter, path string) {
		t.Error(path)
	})
	s := new(exitSession)
	if reply := s.handle(t.Context(), port, exitQuery{Kind: "inspect"}); reply.Phase != "done" {
		t.Fatal(reply)
	}
}

// После stop_sent процесс ещё работает. До разрыва канала повторяем только
// чтение списка, не посылая вторую команду остановки.
func TestExitWaitsForPipeline(t *testing.T) {
	const attempt = "a_11111111111111111111111111111111"
	const task = `{"task":12,"profile":"demo","daemonAlive":true,"attempt":"` + attempt + `"}`
	stops := 0
	polls := 0

	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/tasks":
			if stops > 0 {
				polls++
			}
			if polls > 1 {
				io.WriteString(w, `{"tasks":[]}`)
			} else {
				io.WriteString(w, `{"tasks":[`+task+`]}`)
			}
		case "/api/tasks/12/mobile-state":
			io.WriteString(w, `{"running":true,"identity":{"profile":"demo","attempt":"`+attempt+`",
				"node":"plan","state":"ready","stop":null,"sequence":31,"orchPid":34,"terminal":null,
				"headEventHash":"0000000000000000000000000000000000000000000000000000000000000000"}}`)
		case "/api/tasks/12/graph":
			io.WriteString(w, `{"task":12,"profile":"demo","daemonAlive":true,"readOnly":false,
				"nodes":{"plan":["agent","План"]},"pos":{"plan":[40,140]},"edges":[]}`)
		case "/api/tasks/12/stop":
			if r.Method != "POST" {
				t.Error(r.Method)
			}
			stops++
			io.WriteString(w, `{"ok":true,"outcome":"stop_sent"}`)
		default:
			t.Error(r.URL)
		}
	})

	rows, failure := exitTasks(t.Context(), port)
	if failure != "" || len(rows) != 1 {
		t.Fatal(failure, rows)
	}
	owned := false
	current := func() bool {
		return owned
	}
	if stopPipelines(t.Context(), port, rows, current) || stops != 0 {
		t.Fatal("Потеря владельца должна отменить Stop")
	}
	owned = true
	if !stopPipelines(t.Context(), port, rows, current) || stops != 1 || polls != 2 {
		t.Fatal(stops, polls)
	}
}
