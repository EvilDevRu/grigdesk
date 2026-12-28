//go:build linux && !android

package routes

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"

	"grigdesk.local/tools/client/core/internal/testserver"
)

func testQuery() Query {
	generation := int64(4)
	start := false
	return Query{
		Kind:    "launch",
		Profile: "test",
		Route:   "fix",
		Catalog: catalogHash,
		Task: &Task{
			ID:          "42",
			Title:       "Проверить форму",
			Description: "Снимок карточки",
			Driver:      "tracker",
			Source:      "tracker@" + profileHash,
			Generation:  &generation,
		},
		Launch: &Launch{
			Stamp:       profileHash,
			AutoStart:   &start,
			Environment: &Environment{Workspace: "isolated", Stand: "none"},
			Criteria:    []string{"Стенд запускаю самостоятельно"},
			Command:     "tests",
		},
	}
}

func testOptions(q Query) Options {
	return Options{
		Task:         q.Task.ID,
		Source:       q.Task.Source,
		Profile:      q.Profile,
		Profiles:     []string{q.Profile},
		Routes:       []string{"fix"},
		DefaultRoute: "fix",
		Choices: map[string]RouteOption{
			"fix": {Delivery: "disabled"},
		},
		Runners: []string{"adapter"},
		Hash:    catalogHash,
		Stamp:   profileHash,
	}
}

// Любое различие между показанной формой и свежими условиями останавливает запуск.
// В том числе настройки другого трекера с совпадающим номером задачи.
func TestLaunchGuards(t *testing.T) {
	for _, mode := range []string{
		"task", "owner", "source", "generation", "stamp", "auto", "map", "env", "command", "runner",
		"delivery", "branch", "instrument", "unknown", "running", "old", "dropped", "ok", "diagnosis",
	} {
		t.Run(mode, func(t *testing.T) {
			q := testQuery()
			options := testOptions(q)
			switch mode {
			case "generation":
				q.Task.Generation = nil
			case "source":
				q.Task.Driver = "other"
			case "owner":
				options.Source = "other@" + profileHash
			case "stamp":
				options.Stamp = catalogHash
			case "old":
				options.Stamp = ""
			case "running":
				options.OnConveyor = true
			case "command":
				q.Launch.Command = "make something"
			case "runner":
				q.Launch.Runner = "unknown"
			case "delivery", "branch":
				options.Choices[q.Route] = RouteOption{Delivery: "publish"}
				if mode == "branch" {
					options.Repositories = []Repository{{Name: "repo"}}
				}
			case "instrument", "diagnosis":
				options.Choices[q.Route] = RouteOption{Delivery: "disabled", Instrument: true}
				if mode == "diagnosis" {
					q.Launch.Diagnosis.Kind = "functional"
					q.Launch.Files = []string{"repo/main.go"}
					q.Launch.Runner = "adapter"
				}
			}

			var checks, posts atomic.Int32
			port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
				switch r.Method + " " + r.URL.Path {
				case "GET /api/tasks/42/launch-options":
					query := r.URL.Query()
					if query.Get("source") != q.Task.Source || query.Get("profile") != q.Profile ||
						query.Get("stamp") != "1" {
						t.Errorf("Снимок не привязан к нужной карточке %s", r.URL)
					}
					json.NewEncoder(w).Encode(options)
				case "GET /api/settings/prefs":
					json.NewEncoder(w).Encode(map[string]bool{"pipelineAutoStart": mode == "auto"})
				case "GET /api/routes/test/environment":
					if r.URL.RawQuery != "task=42" {
						t.Error("Пропущен номер задачи для проверки среды")
					}
					if mode == "env" {
						io.WriteString(w, `{"profile":"test","task":"42","environment":null}`)
					} else {
						io.WriteString(w, `{"profile":"test","task":"42",`+
							`"environment":{"workspace":"isolated","stand":"none"}}`)
					}
				case "GET /api/routes/test/editor/map":
					if r.URL.Query().Get("catalogHash") != catalogHash {
						t.Error("Схема прочитана без привязки к версии")
					}
					book := testBook()
					book.Draft = nil
					if mode == "map" {
						book.Commands = nil
					}
					json.NewEncoder(w).Encode(book)
				case "POST /api/tasks/42/launch":
					posts.Add(1)
					if checks.Load() != 1 {
						t.Error("Проверка владельца должна предшествовать записи")
					}
					verifyRequest(t, r, q)
					if mode == "dropped" {
						w.WriteHeader(http.StatusBadGateway)
						return
					}
					attempt := "a_" + strings.Repeat("a", 32)
					identity := map[string]string{
						"profile":     q.Profile,
						"route":       q.Route,
						"attempt":     attempt,
						"catalogHash": catalogHash,
					}
					if mode == "unknown" {
						identity["attempt"] = "mismatch"
					}
					json.NewEncoder(w).Encode(map[string]any{
						"outcome":  "created",
						"profile":  q.Profile,
						"route":    q.Route,
						"attempt":  attempt,
						"identity": identity,
					})
				default:
					t.Errorf("Посторонний запрос %s", r.URL)
					w.WriteHeader(http.StatusNotFound)
				}
			})
			handle := New(func(ctx context.Context, address int, ref Task) string {
				checks.Add(1)
				if ctx == nil || address != port || ref.Source != q.Task.Source || mode == "task" {
					return "routeTaskChanged"
				}
				return ""
			}, nil)
			got := handle(t.Context(), port, q)
			switch mode {
			case "ok", "diagnosis":
				if got.Result != "created" || !attemptID.MatchString(got.Attempt) || posts.Load() != 1 {
					t.Fatalf("Не удалось создать попытку %+v", got)
				}
			case "unknown", "dropped":
				if got.Error != "routeUnknownLaunch" || posts.Load() != 1 {
					t.Fatalf("Неизвестный результат нельзя принять или повторить %+v", got)
				}
			default:
				if got.Error == "" || posts.Load() != 0 {
					t.Fatalf("Небезопасный запрос %+v, записей %d", got, posts.Load())
				}
			}
		})
	}
}

// Ответ о стенде остаётся текстом критериев. Клиент не подменяет команды
// профиля и не включает запуск по умолчанию вместо показанной настройки.
func verifyRequest(t *testing.T, r *http.Request, q Query) {
	t.Helper()
	var body map[string]any
	if json.NewDecoder(r.Body).Decode(&body) != nil || body["expectedLaunch"] != q.Launch.Stamp ||
		body["expectedCatalogHash"] != q.Catalog || body["source"] != q.Task.Source ||
		body["autoStart"] != false || body["profile"] != q.Profile || body["route"] != q.Route ||
		body["title"] != q.Task.Title || body["description"] != q.Task.Description {
		t.Error("Утеряна привязка запуска к показанным данным")
	}
	criteria, ok := body["acceptanceCriteria"].([]any)
	if !ok || len(criteria) != 1 || criteria[0] != q.Launch.Criteria[0] {
		t.Error("Уточнение о среде не попало в критерии")
	}
	count := 9
	if q.Launch.Runner != "" {
		count += 4
		if body["runnerPrimary"] != q.Launch.Runner || body["diagnosisKind"] != "functional" {
			t.Error("Пропущен выбранный исполнитель или диагностика")
		}
	}
	if len(body) != count {
		t.Errorf("Переданы лишние параметры запуска %v", body)
	}
}

// При совпадении номеров в деморежиме карточка второго трекера
// не должна открывать запущенный первым трекером конвейер.
func TestSampleTaskOwner(t *testing.T) {
	q := testQuery()
	q.Kind = "options"
	q.Profile = "atlas"
	q.Launch = nil
	q.Catalog = ""
	q.Route = ""
	examples.Lock()
	examples.tasks[q.Task.ID] = q.Task.Source
	examples.Unlock()
	t.Cleanup(func() {
		examples.Lock()
		defer examples.Unlock()
		delete(examples.tasks, q.Task.ID)
	})

	handle := New(nil, nil)
	owner := handle(t.Context(), 0, q)
	if owner.Options == nil || !owner.Options.OnConveyor {
		t.Fatalf("Владелец не увидел прогон %+v", owner)
	}
	q.Task.Source = q.Task.Driver + "@" + catalogHash
	other := handle(t.Context(), 0, q)
	if other.Error != "routeTaskChanged" || other.Options != nil {
		t.Fatalf("Чужая карточка получила подсказку %+v", other)
	}
}
