//go:build linux && !android

package pipeline

import (
	"encoding/json"
	"io"
	"net/http"
	"sync/atomic"
	"testing"

	"grigdesk.local/tools/client/core/internal/testserver"
)

type closureCase struct {
	name        string
	mode        string
	port        string
	stage       bool
	beforeRoute bool
	terminal    string
	action      string
}

// Адрес решения зависит от того, успел ли маршрут записать курсор.
// До него активный визит и терминальный итог имеют разную форму.
func (tc closureCase) snapshots() (state, preparation, expected payload) {
	state = payload{
		"identity": nil,
		"running":  false,
	}
	expected = payload{"expectedFePort": tc.port}
	if !tc.beforeRoute {
		m := gateHead()
		if tc.terminal != "" {
			m.Terminal = &tc.terminal
		}
		state["identity"] = m
		expected["expectedMobile"] = m
		return state, nil, expected
	}

	preparation = payload{
		"profile":  sampleProfile,
		"attempt":  sampleAttempt,
		"terminal": tc.terminal,
		"identity": nil,
		"running":  false,
	}
	if tc.terminal == "" {
		p := prelude{
			Profile: sampleProfile,
			Attempt: sampleAttempt,
		}
		preparation["identity"] = p
		expected["expectedPrelude"] = p
	} else {
		expected["expectedPrelude"] = closedPrelude{
			Profile:  sampleProfile,
			Attempt:  sampleAttempt,
			Terminal: tc.terminal,
		}
	}

	return state, preparation, expected
}

// Номер, адрес попытки и порт проверяем по телу единственного POST.
// Неполный ответ или отказ сервера не дают права на повторную отправку.
func (tc closureCase) send(t *testing.T, status int, receipt payload) Page {
	t.Helper()

	g := gateGraph()
	g["workspaceMode"] = tc.mode
	if tc.port != "" {
		g["fePort"] = tc.port
	}
	if tc.stage {
		g["sandbox"] = payload{"step": "build"}
	}

	state, preparation, expected := tc.snapshots()
	path := "/close"
	if tc.action == "down" {
		path = "/sandbox/down"
	}

	var posts atomic.Int32
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "GET " + samplePath + "/mobile-state":
			response(t, w, state)
		case "GET " + samplePath + "/prelude-state":
			response(t, w, preparation)
		case "GET " + samplePath + "/graph":
			response(t, w, g)
		case "POST " + samplePath + path:
			posts.Add(1)
			raw, err := io.ReadAll(r.Body)
			want, _ := json.Marshal(expected)
			if err != nil || string(raw) != string(want) || r.Header.Get("Origin") != "http://"+r.Host {
				t.Errorf("Подтверждение %s, нужно %s", raw, want)
			}
			w.WriteHeader(status)
			response(t, w, receipt)
		default:
			t.Error(r.Method, r.URL)
		}
	})

	page := Handle(t.Context(), port, query("card"))
	if page.Error != "" || page.Card == nil || page.Card.Closure == nil {
		t.Fatal(page)
	}
	card := page.Card
	if card.Closure.Kind != tc.action || card.Closure.Port != tc.port ||
		card.Closure.Shared != (tc.mode == "shared") || card.Terminal != tc.terminal ||
		tc.terminal != "" && card.Command != "" {
		t.Fatal(card, card.Closure)
	}
	q := query(tc.action)
	q.Closure = card.Closure
	q.Revision = card.Revision
	reply := Handle(t.Context(), port, q)
	if posts.Load() != 1 {
		t.Fatal(reply, posts.Load())
	}

	return reply
}

// Оба сценария оставляют архив. У обычного закрытия сервер
// дополнительно подтверждает режим рабочей папки.
func (tc closureCase) exercise(t *testing.T) {
	t.Helper()

	outcome := tc.terminal
	if outcome == "" {
		outcome = "abandoned"
	}
	success := payload{
		"ok":       true,
		"archived": []string{},
		"attempt":  outcome,
	}
	notice := "pipeClosed"
	if tc.action == "down" {
		notice = "pipeStandRemoved"
	} else {
		success["workspaceMode"] = tc.mode
	}

	if reply := tc.send(t, http.StatusOK, success); reply.Notice != notice {
		t.Fatal(reply)
	}
}

// Общий стенд остаётся даже с портом. Сборка может оставить часть
// ресурсов раньше выдачи порта, а закрытый журнал ещё требует архивации.
func TestCloseAttempt(t *testing.T) {
	for _, tc := range []closureCase{
		{
			name:   "no-stand",
			mode:   "isolated",
			action: "close",
		},
		{
			name:   "own",
			mode:   "isolated",
			port:   "4303",
			action: "down",
		},
		{
			name:     "terminal-own",
			mode:     "isolated",
			port:     "4303",
			action:   "down",
			terminal: "abandoned",
		},
		{
			name:     "terminal-shared",
			mode:     "shared",
			port:     "4303",
			action:   "close",
			terminal: "completed",
		},
		{
			name:        "partial-stand",
			mode:        "isolated",
			beforeRoute: true,
			stage:       true,
			action:      "down",
		},
		{
			name:        "terminal-prelude",
			mode:        "shared",
			beforeRoute: true,
			terminal:    "completed",
			action:      "close",
		},
	} {
		t.Run(tc.name, tc.exercise)
	}
}

// Состояния из очереди недостаточно. Прямой вызов тоже перечитывает
// режим окружения и отвергает подтверждение при смене порта или визита.
func TestClosureDrift(t *testing.T) {
	m := gateHead()
	q := query("down")
	q.Closure = &Closure{
		Kind: "down",
		Port: "4303",
	}
	q.Revision = head{Mobile: &m}.revision(q.Task)

	for _, change := range []string{
		"shared", "port", "invalid-port", "missing", "unknown",
		"running", "stale", "cleanup", "readOnly", "preparing",
	} {
		t.Run(change, func(t *testing.T) {
			g := gateGraph()
			g["workspaceMode"] = "isolated"
			g["fePort"] = "4303"
			next := m
			switch change {
			case "shared":
				g["workspaceMode"] = "shared"
			case "port":
				g["fePort"] = "4304"
			case "invalid-port":
				g["fePort"] = "70000"
			case "missing":
				delete(g, "fePort")
			case "unknown":
				delete(g, "workspaceMode")
			case "running":
				g["daemonAlive"] = true
			case "stale":
				next.Sequence++
			case "cleanup":
				g["cleanupAction"] = payload{}
			case "readOnly":
				g["readOnly"] = true
			case "preparing":
				g["holdPending"] = true
			}
			port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
				switch path {
				case samplePath + "/mobile-state":
					response(t, w, payload{
						"identity": next,
						"running":  change == "running",
					})
				case samplePath + "/graph":
					response(t, w, g)
				default:
					t.Error(path)
				}
			})
			if page := Handle(t.Context(), port, q); page.Error != "expired" {
				t.Fatal(page)
			}
		})
	}
}

// Даже синтаксически успешная квитанция не подтверждает архив без
// результата попытки. Частичный сбой сноса нельзя автоматически повторять.
func TestClosureFailure(t *testing.T) {
	q := query("close")
	q.Closure = &Closure{Kind: "close"}
	for _, raw := range []string{
		`{"ok":true}`,
		`{"ok":true,"attempt":"completed","workspaceMode":"isolated"}`,
		`{"ok":true,"attempt":"abandoned","archived":[],"workspaceMode":"shared"}`,
		`{"ok":true,"attempt":"running","archived":[],"workspaceMode":"isolated"}`,
		`{"ok":false,"attempt":"completed","archived":[],"workspaceMode":"isolated"}`,
	} {
		if result := q.closeReceipt([]byte(raw)); result.Error != "pipeUnconfirmed" {
			t.Fatal(raw, result)
		}
	}

	q.Kind = "down"
	q.Revision = sampleHead
	if q.validCommand() {
		t.Fatal("Закрытие подменено сносом")
	}

	down := closureCase{
		mode:   "isolated",
		port:   "4303",
		action: "down",
	}
	for code, want := range map[string]string{
		"sandbox_down_failed":    "pipeDownFailed",
		"sandbox_archive_failed": "pipeArchiveFailed",
		"not_configured":         "pipeDownUnavailable",
		"unknown":                "pipeUnconfirmed",
	} {
		status := http.StatusInternalServerError
		if code == "not_configured" {
			status = http.StatusNotImplemented
		}

		result := down.send(t, status, payload{"error": code})
		if result.Error != want {
			t.Fatal(code, result)
		}
	}
}
