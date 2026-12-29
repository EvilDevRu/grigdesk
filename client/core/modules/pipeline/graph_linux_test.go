//go:build linux && !android

package pipeline

import (
	"encoding/json"
	"testing"
)

// Обычный ответ графа сохраняет сведения о выполненном запуске и о будущем
// этапе независимо. Для прежнего сервера поля скорости остаются пустыми.
func TestStageModelProjection(t *testing.T) {
	var data graph
	err := json.Unmarshal([]byte(`{
		"pos": {"plan": [0, 0], "build": [1, 0], "ship": [2, 0]},
		"nodes": {"plan": ["agent"], "build": ["agent"], "ship": ["agent"]},
		"edges": [["plan", "build", "", "plain"], ["build", "ship", "", "plain"]],
		"statuses": {"plan": "done", "build": "done", "ship": "pending"},
		"nodeMeta": {
			"plan": {"runner": {"actual": "worker", "model": "legacy"}},
			"build": {"runner": {
				"actual": "backup",
				"model": "current",
				"speed": "fast",
				"models": {"worker": {"exact": "next", "speed": "standard"}}
			}},
			"ship": {"runner": {
				"primary": "worker",
				"model": null,
				"speed": null,
				"models": {"worker": {"label": "Mini", "speed": "ultrafast"}, "backup": null}
			}}
		}
	}`), &data)
	if err != nil {
		t.Fatal(err)
	}

	card := data.project(0)
	if card == nil || len(card.Nodes) != 3 {
		t.Fatal("Потерян этап графа")
	}
	plan := card.find("plan").Runner
	build := card.find("build").Runner
	ship := card.find("ship").Runner
	if plan.Speed != "" || plan.Model != "legacy" || build.Speed != "fast" || build.Model != "current" ||
		build.Actual != "backup" || ship.Model != "" || ship.Speed != "" {
		t.Fatal(plan, build, ship)
	}
	if future := ship.Models[ship.Primary]; future == nil || future.Label != "Mini" ||
		future.Speed != "ultrafast" {
		t.Fatal(ship.Models)
	}
}

// Служебная песочница не входит в счётчик этапов маршрута.
// Пока она строится, карточка должна открывать её вместо будущей проверки.
func TestRunningSandboxWithoutCurrentStage(t *testing.T) {
	var data graph
	err := json.Unmarshal([]byte(`{
		"readOnly": false, "daemonAlive": true, "progress": {"current": null},
		"pos": {"check": [0, 0], "sandbox": [1, 1]},
		"nodes": {"check": ["code"], "sandbox": ["code"]},
		"statuses": {"check": "pending", "sandbox": "run"},
		"edges": [["sandbox", "check", "", "plain"]]
	}`), &data)
	if err != nil {
		t.Fatal(err)
	}

	if card := data.project(0); card.Current != "sandbox" {
		t.Fatalf("во время сборки выбран %q", card.Current)
	}

	data.Progress.Current = "check"
	if card := data.project(0); card.Current != "check" {
		t.Fatalf("подменён явный этап маршрута на %q", card.Current)
	}

	data.Progress.Current = ""
	data.DaemonAlive = false
	if card := data.project(0); card.Current != "check" || card.find("sandbox").Status != "paused" {
		t.Fatalf("после остановки выбран %q, песочница %q", card.Current, card.find("sandbox").Status)
	}
}
