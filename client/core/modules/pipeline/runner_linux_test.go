//go:build linux && !android

package pipeline

import (
	"encoding/json"
	"net/http"
	"reflect"
	"slices"
	"sync/atomic"
	"testing"

	"grigdesk.local/tools/client/core/internal/testserver"
)

// Параметры запроса совпадают с остановкой из gateHead.
// Отдельный ключ политики отличает её от ключа состояния.
func runnerQuery(kind string) Query {
	q := query(kind)
	q.Target = "plan"
	q.Key = "PLAN_AGENT"
	q.Revision = head{Mobile: new(gateHead())}.revision(q.Task)
	return q
}

// Отдельный ключ политики и другая базовая модель позволяют заметить,
// если вместо ответа настроек клиент использует данные из графа.
func runnerView(q Query) payload {
	return payload{
		"schema":          1,
		"identity":        q.runnerIdentity(),
		"revision":        7,
		"catalogRevision": "current",
		"actual":          nil,
		"receipt":         nil,
		"chain":           []string{"worker"},
		"selection": payload{
			"parametersFor": "worker",
			"primary":       "worker",
			"model":         nil,
			"effort":        "",
			"speed":         "fast",
		},
		"effective": payload{
			"primary": "worker",
			"model":   "full",
			"effort":  "",
			"speed":   "fast",
		},
		"inherited": payload{
			"primary": "other",
			"model":   "full",
			"effort":  "high",
			"chain":   []string{"other"},
		},
		"sources": payload{
			"primary": "node",
			"model":   "profile",
			"effort":  "node",
			"speed":   "node",
		},
		"models": []payload{{
			"id":         "full",
			"label":      "Full",
			"efforts":    []string{"", "high"},
			"speedModes": []string{"standard", "fast", "ultrafast"},
		}},
	}
}

// Прежний сервер игнорирует новый Accept. Тогда сначала читаем сохранённое
// назначение, затем запрашиваем список и точный каталог исполнителя.
func TestRunnerOptions(t *testing.T) {
	q := runnerQuery("runnerOptions")
	reads := make(chan string, 4)
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/factory/runners" {
			response(t, w, payload{"runners": []string{"other", "worker", "worker", "bad/id"}})
			return
		}
		a := r.URL.Query()
		accept := runnerAccept
		if a.Get("provider") == "" {
			accept = runnerEditorAccept
		}
		if r.Method != "GET" || r.URL.Path != samplePath+"/runner/options" ||
			r.Header.Get("Accept") != accept || a.Get("node") != q.Target || a.Get("stage") != q.Key ||
			a.Get("profile") != sampleProfile || a.Get("attempt") != sampleAttempt {
			t.Error("Неверный запрос настроек", r.URL)
		}
		reads <- a.Get("provider")
		view := runnerView(q)
		if a.Get("provider") == "" {
			view["models"] = []payload{}
		}
		response(t, w, view)
	})

	page := Handle(t.Context(), port, q)
	view := page.Settings
	if page.Error != "" || view == nil || !view.WithSpeed || view.NextID == "" || view.Provider != "worker" ||
		!slices.Equal(page.Runners, []string{"other", "worker"}) || len(view.Models) != 1 ||
		len(view.Models[0].SpeedModes) != 3 || view.Selection.Effort == nil || *view.Selection.Effort != "" ||
		len(reads) != 2 || <-reads != "" || <-reads != "worker" {
		t.Fatal(page, view)
	}
}

// Начальный снимок заполняет форму за одно обращение даже при пустом
// каталоге. Чужой черновик не должен получить модели текущего назначения.
func TestRunnerEditor(t *testing.T) {
	q := runnerQuery("runnerOptions")
	var reads atomic.Int32
	var empty atomic.Bool
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		reads.Add(1)
		view := runnerView(q)
		if r.Method != "GET" || r.URL.Path != samplePath+"/runner/options" {
			t.Error("Лишний запрос редактора", r.URL)
		}
		if r.URL.Query().Get("provider") == "other" && r.Header.Get("Accept") == runnerAccept {
			view["catalogRevision"] = "other-models"
			response(t, w, view)
			return
		}
		if r.Header.Get("Accept") != runnerEditorAccept || r.URL.Query().Has("provider") {
			t.Error("Неверное открытие редактора", r.URL)
		}
		if empty.Load() {
			view["models"] = []payload{}
		}
		response(t, w, payload{
			"settings": view,
			"runners":  []string{"worker", "other", "other", "bad/id"},
		})
	})

	page := Handle(t.Context(), port, q)
	if reads.Load() != 1 || page.Error != "" || !slices.Equal(page.Runners, []string{"worker", "other"}) ||
		page.Settings == nil || !page.Settings.editable() || !page.Settings.WithSpeed {
		t.Fatal(page, reads.Load())
	}

	empty.Store(true)
	page = Handle(t.Context(), port, q)
	if reads.Load() != 2 || page.Error != "pipeRunnerNoCatalog" || len(page.Runners) != 2 ||
		page.Settings == nil || page.Settings.editable() {
		t.Fatal(page, reads.Load())
	}

	draft := q
	draft.Provider = "other"
	page = Handle(t.Context(), port, draft)
	if reads.Load() != 4 || page.Error != "" || page.Settings == nil ||
		page.Settings.Provider != "other" || page.Settings.CatalogRevision != "other-models" {
		t.Fatal(page, reads.Load())
	}
}

// Отсутствие каталога не стирает подтверждённое назначение. Снимок
// другого этапа и некорректная эпоха не могут открыть редактирование.
func TestRunnerCatalogFailure(t *testing.T) {
	q := runnerQuery("runnerOptions")
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/factory/runners" {
			response(t, w, payload{"runners": []string{"other"}})
		} else if r.URL.Query().Get("provider") == "" {
			response(t, w, runnerView(q))
		} else {
			w.WriteHeader(503)
			response(t, w, payload{"error": "settings_rejected"})
		}
	})
	page := Handle(t.Context(), port, q)
	if page.Error != "pipeRunnerNoCatalog" || page.Settings == nil || page.Settings.editable() ||
		page.Settings.Selection.ParametersFor != "worker" || len(page.Runners) != 1 {
		t.Fatal(page)
	}

	for _, key := range []string{"schema", "identity", "revision", "actual", "models", "selection"} {
		value := runnerView(q)
		value[key] = payload{}
		if key == "actual" {
			value[key] = payload{"run": payload{
				"id":    "run",
				"epoch": 0,
			}}
		}
		raw, _ := json.Marshal(value)
		if _, failure := q.decodeOptions(raw, ""); failure == "" {
			t.Error("Принято некорректное поле", key)
		}
	}
}

// Проверяем весь путь от ключа агента в графе до квитанции. Отдельно
// проверяем сброс ускорения, явное пустое усилие и запрет записи за воротами.
func TestRunnerSave(t *testing.T) {
	q := runnerQuery("runnerSave")
	q.Change = &RunnerChange{
		Mode:             "next",
		RequestID:        "change-1",
		CatalogRevision:  "current",
		ExpectedRevision: new(int64(7)),
		WithSpeed:        true,
		Selection: runnerSelection{
			Primary:       new("worker"),
			ParametersFor: "worker",
			Effort:        new(""),
		},
	}
	var writes atomic.Int32
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case samplePath + "/mobile-state":
			response(t, w, payload{
				"identity": gateHead(),
				"running":  false,
			})
		case samplePath + "/graph":
			data := gateGraph()
			data["runnerKeys"] = payload{"plan": "PLAN_AGENT"}
			response(t, w, data)
		case samplePath + "/runner/settings":
			writes.Add(1)
			if r.Method != "POST" || r.Header.Get("Accept") != runnerAccept ||
				r.Header.Get("Origin") != "http://"+r.Host || r.Header.Get("Content-Type") != "application/json" {
				t.Error("Неверные заголовки записи")
			}
			var body payload
			if json.NewDecoder(r.Body).Decode(&body) != nil {
				t.Error("Не прочитан запрос")
			}
			want := payload{
				"identity": map[string]any{
					"task":    sampleTask,
					"profile": sampleProfile,
					"attempt": sampleAttempt,
					"node":    "plan",
					"stage":   "PLAN_AGENT",
				},
				"mode":             "next",
				"expectedRun":      nil,
				"requestId":        "change-1",
				"expectedRevision": 7.0,
				"catalogRevision":  "current",
				"selection": map[string]any{
					"primary":       "worker",
					"parametersFor": "worker",
					"effort":        "",
					"speed":         nil,
					"model":         nil,
				},
			}
			if !reflect.DeepEqual(body, want) {
				t.Error("Запись не совпала с выбором", body)
			}
			view := runnerView(runnerQuery("runnerSave"))
			view["selection"] = body["selection"]
			view["revision"] = 8
			view["receipt"] = payload{
				"requestId": "change-1",
				"state":     "saved",
			}
			response(t, w, view)
		default:
			t.Error(r.URL)
		}
	})

	if reply := Handle(t.Context(), port, q); reply.Notice != "pipeRunnerSaved" || reply.Settings == nil {
		t.Fatal(reply)
	}
	q.Target = "gate_plan"
	if reply := Handle(t.Context(), port, q); reply.Error != "expired" {
		t.Fatal(reply)
	}
	q.Target, q.Key = "plan", "PLAN"
	if reply := Handle(t.Context(), port, q); reply.Error != "expired" || writes.Load() != 1 {
		t.Fatal(reply)
	}
}

// Старый контракт запрещает даже speed:null. При смене исполнителя
// используем новый каталог, сохраняя исходные ожидания ревизии и запуска.
func TestRunnerProvider(t *testing.T) {
	q := runnerQuery("runnerSave")
	q.Change = &RunnerChange{
		Mode:             "next",
		RequestID:        "pick-provider",
		ExpectedRevision: new(int64(7)),
		Selection:        runnerSelection{ParametersFor: "other"},
	}
	var writes atomic.Int32
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case samplePath + "/mobile-state":
			response(t, w, payload{
				"identity": gateHead(),
				"running":  false,
			})
		case samplePath + "/graph":
			data := gateGraph()
			data["nodeMeta"] = payload{"plan": payload{"runner": payload{"stage": "PLAN_AGENT"}}}
			response(t, w, data)
		case samplePath + "/runner/options", samplePath + "/runner/settings":
			view := runnerView(runnerQuery("runnerOptions"))
			delete(view["selection"].(payload), "speed")
			delete(view["sources"].(payload), "speed")
			delete(view["models"].([]payload)[0], "speedModes")
			if r.Method == "GET" {
				if r.URL.Query().Get("provider") != "other" {
					t.Error("Неверный исполнитель")
				}
			} else {
				writes.Add(1)
				var body payload
				if json.NewDecoder(r.Body).Decode(&body) != nil || body["catalogRevision"] != "current" {
					t.Error("Не передана ревизия каталога")
				}
				params := body["selection"].(map[string]any)
				if _, exists := params["speed"]; exists || params["primary"] != nil || params["effort"] != nil {
					t.Error("Нарушена совместимость", params)
				}
				view["selection"] = params
				view["effective"].(payload)["primary"] = "other"
				view["revision"] = 8
				view["receipt"] = payload{
					"requestId": "pick-provider",
					"state":     "saved",
				}
			}
			response(t, w, view)
		default:
			t.Error(r.URL)
		}
	})
	q.Change.ExpectedRevision = new(int64(6))
	if reply := Handle(t.Context(), port, q); reply.Error != "pipeRunnerChanged" || writes.Load() != 0 {
		t.Fatal(reply)
	}
	q.Change.ExpectedRevision = new(int64(7))
	if reply := Handle(t.Context(), port, q); reply.Notice != "pipeRunnerSaved" ||
		reply.Settings.WithSpeed || writes.Load() != 1 {
		t.Fatal(reply)
	}
}

// Проверяем ожидание именно известной эпохи. Сервер мог принять команду
// до разрыва связи, повторный POST без действия человека запрещён.
func TestRunnerRestartReceipt(t *testing.T) {
	live := gateHead()
	live.State = "running"
	live.Node = new("plan")
	live.PID = 234
	q := runnerQuery("runnerSave")
	q.Revision = head{
		Mobile:  &live,
		Running: true,
	}.revision(q.Task)
	q.Change = &RunnerChange{
		Mode:             "restart",
		RequestID:        "restart-1",
		ExpectedRevision: new(int64(7)),
		ExpectedRun: &runnerEpoch{
			ID:    "first",
			Epoch: 3,
		},
		CatalogRevision: "current",
		WithSpeed:       true,
		Selection: runnerSelection{
			ParametersFor: "worker",
			Primary:       new("worker"),
			Effort:        new(""),
			Speed:         new("fast"),
		},
	}

	var writes, reads atomic.Int32
	states := []string{"pending", "consumed", "started", "failed", "stale", "saved", "foreign"}
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case samplePath + "/mobile-state":
			response(t, w, payload{
				"identity": live,
				"running":  true,
			})
		case samplePath + "/graph":
			data := gateGraph()
			data["daemonAlive"] = true
			data["progress"] = payload{"current": "plan"}
			data["statuses"] = payload{"plan": "run"}
			data["runnerKeys"] = payload{"plan": "PLAN_AGENT"}
			response(t, w, data)
		case samplePath + "/runner/settings":
			writes.Add(1)
			var body RunnerChange
			if json.NewDecoder(r.Body).Decode(&body) != nil || body.Mode != "restart" ||
				!reflect.DeepEqual(body.ExpectedRun, q.Change.ExpectedRun) || body.RequestID != q.Change.RequestID {
				t.Error("В перезапуск не передан исходный запуск")
			}
			w.WriteHeader(http.StatusBadGateway)
		case samplePath + "/runner/options":
			if r.Method != "GET" || r.URL.Query().Has("provider") {
				t.Error("После обрыва допустимо только чтение квитанции")
			}
			i := int(reads.Add(1)) - 1
			if i >= len(states) {
				t.Error("Лишний повтор после сбоя")
				return
			}
			view := runnerView(q)
			view["revision"] = 8
			requestID := "restart-1"
			state := states[i]
			if state == "foreign" {
				requestID = "another"
				state = "started"
			}
			view["receipt"] = payload{
				"requestId": requestID,
				"state":     state,
			}
			response(t, w, view)
		default:
			t.Error(r.URL)
		}
	})

	for i, state := range states {
		reply := Handle(t.Context(), port, q)
		if writes.Load() != int32(i+1) || reads.Load() != int32(i+1) {
			t.Fatal("Неверное количество обращений", state, writes.Load(), reads.Load())
		}
		switch state {
		case "pending", "consumed",
			"started":
			if reply.Notice != "pipeRunnerRestarting" || reply.Retry != nil {
				t.Fatal(state, reply)
			}
		case "failed",
			"stale":
			if reply.Error != "pipeRunnerRestartFailed" || reply.Retry != nil {
				t.Fatal(state, reply)
			}
		default:
			if reply.Error != "pipeRunnerUnknown" || !reflect.DeepEqual(reply.Retry, q.Change) {
				t.Fatal(state, reply)
			}
		}
	}
}

// Проверяем, что принадлежность к агенту и ожидаемая ревизия
// не дают права сохранять изменения в завершённом прогоне.
func TestRunnerTerminal(t *testing.T) {
	finished := gateHead()
	finished.Terminal = new("completed")
	q := runnerQuery("runnerSave")
	q.Revision = head{
		Mobile:   &finished,
		Terminal: "completed",
	}.revision(q.Task)
	q.Change = &RunnerChange{
		Mode:             "next",
		RequestID:        "finished",
		ExpectedRevision: new(int64(7)),
		CatalogRevision:  "current",
		Selection:        runnerSelection{ParametersFor: "worker"},
	}
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		if path != samplePath+"/mobile-state" {
			t.Error(path)
		}
		response(t, w, payload{
			"identity": finished,
			"running":  false,
		})
	})
	if reply := Handle(t.Context(), port, q); reply.Error != "expired" {
		t.Fatal(reply)
	}
}

// Неполные поля не должны превращаться в наследование из профиля.
// Старый ответ без параметров скорости сохраняет работоспособность.
func TestRunnerWireSelection(t *testing.T) {
	q := runnerQuery("runnerOptions")
	for _, key := range []string{"primary", "parametersFor", "model", "effort", "speed"} {
		value := runnerView(q)
		delete(value["selection"].(payload), key)
		raw, _ := json.Marshal(value)
		_, failure := q.decodeOptions(raw, "")
		if (failure == "") != (key == "speed") {
			t.Error("Проверка пропущенного поля", key, failure)
		}
	}
}

// Повторное открытие проверяет одновременно идентификатор, ревизию
// и содержимое записи. Даже при совпадении id чужой выбор не считается успехом.
func TestRunnerReopen(t *testing.T) {
	q := runnerQuery("runnerOptions")
	q.Change = &RunnerChange{
		Mode:             "next",
		RequestID:        "save-7",
		CatalogRevision:  "current",
		ExpectedRevision: new(int64(7)),
		WithSpeed:        true,
		Selection: runnerSelection{
			ParametersFor: "worker",
			Primary:       new("worker"),
			Effort:        new(""),
			Speed:         new("fast"),
		},
	}

	var phase atomic.Int32
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		if path == "/api/factory/runners" {
			response(t, w, payload{"runners": []string{"worker"}})
			return
		}
		view := runnerView(q)
		if phase.Load() > 0 {
			view["revision"] = 8
			view["receipt"] = payload{
				"requestId": "save-7",
				"state":     "saved",
			}
			if phase.Load() == 1 {
				view["selection"].(payload)["speed"] = "standard"
			}
		}
		response(t, w, view)
	})

	if reply := Handle(t.Context(), port, q); reply.Error != "pipeRunnerUnknown" || reply.Retry == nil {
		t.Fatal(reply)
	}
	phase.Store(1)
	if reply := Handle(t.Context(), port, q); reply.Error != "pipeRunnerChanged" || reply.Retry != nil {
		t.Fatal(reply)
	}
	phase.Store(2)
	if reply := Handle(t.Context(), port, q); reply.Notice != "pipeRunnerSaved" || reply.Retry != nil {
		t.Fatal(reply)
	}
}
