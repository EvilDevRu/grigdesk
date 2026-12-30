package state

import (
	"slices"
	"strings"
	"testing"
)

// В истории остаются все решения, в контексте — лишь действующие.
// Невыполненная дуга с тем же списком reset ничего не отменяет.
func TestStageHistoryReset(t *testing.T) {
	gate := func(node, outcome, reason string) StageEvent {
		return StageEvent{Data: record{
			"kind": "commit", "node": node, "outcome": outcome, "reason": reason,
			"before": record{"state": "paused", "pauseReason": "human gate: " + node},
			"after":  record{"state": "ready"},
		}}
	}
	reset := record{"rewind": "review", "reset": []any{"review", "gate_accept", "ship"}}
	events := []StageEvent{
		{Data: record{"kind": "init"}},
		gate("gate_plan", "approved", ""),
		gate("gate_cause", "approved", ""),
		gate("gate_accept", "approved", ""),
		{Data: record{"kind": "human-rewind", "node": "ship", "after": record{"state": "ready"},
			"action": record{"rewind": "ship", "reset": []any{"ship"}}}},
		{Data: record{"kind": "rewind-limit", "node": "ship", "outcome": "failed",
			"action": reset, "after": record{"state": "stopped"}}},
	}
	history := stageHistory(events)
	want := []string{"gate_plan:approved:1", "gate_cause:approved:2", "gate_accept:approved:3", "ship:failed:5"}
	if !slices.Equal(history.Results, want) || len(history.Gates) != 3 {
		t.Fatalf("потеряны действующие решения: %+v", history)
	}
	events = append(events, StageEvent{Data: record{
		"kind": "human-rewind", "node": "review", "action": reset, "after": record{"state": "ready"},
	}})
	history = stageHistory(events)
	if !slices.Equal(history.Results, want) || len(history.Gates) != 2 || history.Gates["gate_accept"].Status != "" {
		t.Fatalf("возврат через приёмку изменил чужое решение или историю: %+v", history)
	}
	rejected := gate("gate_accept", "rejected", "Проверь отчёт")
	rejected.Data["action"] = reset
	events = append(events, rejected)
	if decision := stageHistory(events).Gates["gate_accept"]; decision.Comment != "Проверь отчёт" ||
		decision.Status != "rejected" {
		t.Fatalf("причина возврата самих ворот потеряна: %+v", decision)
	}
	events = append(events, StageEvent{Data: record{"kind": "pause", "node": "gate_accept"}})
	if _, ok := stageHistory(events).Gates["gate_accept"]; ok {
		t.Fatal("новый запрос решения сохранил предыдущий ответ")
	}
}

// Специальный комментарий исполнителя не меняет служебную семантику визита.
// Многострочные причины пригодны для повторной проекции и помещаются в журнал.
func TestSkippedReason(t *testing.T) {
	if SkippedReason(" \t"+RecoveryCommitReason+"\n") != "" || SkippedReason("\n") != "" {
		t.Fatal("комментарий стал командой восстановления или пустой причиной")
	}
	if got := SkippedReason("  временно\nнет\u2028доступа\x00"); got != "временно нет доступа" {
		t.Fatalf("некорректная строка: %q", got)
	}
	reason := SkippedReason(strings.Repeat("а", maxReasonRunes+1))
	if !validReason(reason) || !strings.HasSuffix(reason, "…") || len([]rune(reason)) != maxReasonRunes {
		t.Fatal("причина не укладывается в формат журнала")
	}
}
