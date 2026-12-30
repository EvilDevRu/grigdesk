package state

import (
	"fmt"
	"maps"
	"strconv"
	"time"
)

// PauseStage отмечает ожидание человека на exact head.
// Готовый повтор того же ожидания возвращает существующий cursor.
func (s Store) PauseStage(task, id string, expected StageSnapshot, reason string) (StageSnapshot, error) {
	if !attemptPattern.MatchString(id) || !validReason(reason) {
		return StageSnapshot{}, fmt.Errorf("stage: нужна точная попытка и причина ожидания")
	}
	t, err := s.openTask(task, true)
	if err != nil {
		return StageSnapshot{}, err
	}
	defer t.close()
	ledger, dir, err := t.loadStage(task, id, true)
	if dir != nil {
		defer dir.Close()
	}
	if err != nil {
		return StageSnapshot{}, err
	}
	current := ledger.snapshot()
	if current != expected {
		return StageSnapshot{}, fmt.Errorf("%w: FACTORY_ERROR=stale_stage", ErrConflict)
	}
	before := objectField(ledger.pointer, "cursor")
	if current.State == "paused" && before["pauseReason"] == reason {
		return current, nil
	}
	if current.State != "ready" {
		return StageSnapshot{}, fmt.Errorf("%w: cursor не готов к ожиданию", ErrConflict)
	}
	sequence := current.Sequence + 1
	event := ledger.identity()
	maps.Copy(event, record{
		"sequence": wireNumber(sequence), "at": time.Now().UTC().Format(time.RFC3339),
		"kind": "pause", "node": current.CurrentNode, "outcome": nil, "reason": reason,
		"action": nil, "previousEventHash": current.HeadEventHash, "before": before,
		"after": makeCursor("paused", current.CurrentNode, nil, reason, before["lastCommit"]),
	})
	if err := ledger.validateEvent(event, before, current.HeadEventHash, sequence); err != nil {
		return StageSnapshot{}, err
	}
	return ledger.append(dir, event, true, publishFile)
}

type GateDecision struct {
	Status, Comment string
}

type StageHistory struct {
	Results []string
	Gates   map[string]GateDecision
}

// StageResults оставляет исторический список исходов для читателей журнала.
// Исполнители получают его вместе с решениями на ту же ревизию через ReadStageHistory.
func (s Store) StageResults(task, id string) ([]string, error) {
	history, err := s.ReadStageHistory(task, id, "")
	return history.Results, err
}

// ReadStageHistory проверяет цепочку один раз для обеих частей контекста.
// Смена головы между выбором узла и подготовкой его задания отменяет чтение.
func (s Store) ReadStageHistory(task, id, expectedHead string) (StageHistory, error) {
	if !attemptPattern.MatchString(id) {
		return StageHistory{}, fmt.Errorf("stage: нужна точная попытка")
	}
	t, err := s.openTask(task, false)
	if err != nil {
		return StageHistory{}, err
	}
	defer t.close()
	ledger, dir, err := t.loadStage(task, id, false)
	if dir != nil {
		defer dir.Close()
	}
	if err != nil {
		return StageHistory{}, err
	}
	if expectedHead != "" && ledger.snapshot().HeadEventHash != expectedHead {
		return StageHistory{}, fmt.Errorf("%w: FACTORY_ERROR=stale_stage", ErrConflict)
	}
	return stageHistory(ledger.events), nil
}

// История сохраняет все визиты. Для действующих решений учитываем только выполненные
// возвраты: при остановке по лимиту дуга записана, но её сброс ещё не произошёл.
// Отказ сам может вернуть маршрут за ворота, поэтому он заменяет прежнее решение после сброса.
func stageHistory(events []StageEvent) StageHistory {
	history := StageHistory{Gates: make(map[string]GateDecision)}
	for i, event := range events {
		row := event.Data
		node, outcome := stringField(row, "node"), stringField(row, "outcome")
		if i > 0 && outcome != "" {
			history.Results = append(history.Results, node+":"+outcome+":"+strconv.Itoa(i))
		}
		if row["kind"] == "pause" {
			delete(history.Gates, node)
		}
		for _, raw := range event.ResetNodes() {
			id, _ := raw.(string)
			delete(history.Gates, id)
		}
		before := objectField(row, "before")
		if row["kind"] == "commit" && before["state"] == "paused" &&
			before["pauseReason"] == "human gate: "+node && (outcome == "approved" || outcome == "rejected") {
			history.Gates[node] = GateDecision{Status: outcome, Comment: stringField(row, "reason")}
		}
	}
	return history
}

// ResetNodes отделяет реально пройденную дугу от остановленной сторожем.
// Контекст исполнителя и витрина сбрасывают решения одного и того же набора узлов.
func (e StageEvent) ResetNodes() []any {
	if objectField(e.Data, "after")["state"] != "ready" {
		return nil
	}
	reset, _ := objectField(e.Data, "action")["reset"].([]any)
	return reset
}

// ReadStageTail возвращает последний event только для заново подтверждённого head.
// Caller получает оригинальные байты и не может менять их через API.
func (s Store) ReadStageTail(task, id, expected string) (StageEvent, error) {
	if !attemptPattern.MatchString(id) || !digestPattern.MatchString(expected) {
		return StageEvent{}, fmt.Errorf("stage: нужен exact head")
	}
	t, err := s.openTask(task, false)
	if err != nil {
		return StageEvent{}, err
	}
	defer t.close()
	ledger, dir, err := t.loadStage(task, id, false)
	if dir != nil {
		defer dir.Close()
	}
	if err != nil {
		return StageEvent{}, err
	}
	last := ledger.events[len(ledger.events)-1]
	if last.Hash != expected {
		return StageEvent{}, fmt.Errorf("%w: head сменился", ErrConflict)
	}
	return last, nil
}
