//go:build linux && !android

package pipeline

import (
	"encoding/json"
	"testing"
)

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
