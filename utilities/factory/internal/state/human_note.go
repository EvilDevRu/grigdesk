package state

import (
	"fmt"
	"slices"
)

// RecoveryCommitReason помечает коммит восстановления после снятой инструментации.
// Узел при таком коммите никем не исполнялся, поэтому он не отрабатывает указание.
const RecoveryCommitReason = "узел не исполнялся: при восстановлении снята инструментация"

// EmptyHumanRewindReason — служебная причина GrigDesk для пустого поля возврата.
// Старые попытки уже хранят её в журнале, поэтому она остаётся совместимой с прежним CLI.
const EmptyHumanRewindReason = "возврат из GrigDesk"

// closingKinds — события, после которых узел считается отработанным для указания.
// Список совпадает с рабочими интервалами worktime: это исходы, закрывающие визит.
var closingKinds = []string{"commit", "rewind-limit", "no-progress", "loop-ceiling"}

// StageHumanNote читает последнее адресованное указание человека для узла из
// подтверждённой цепочки попытки. Источник — immutable события: human-rewind на
// самом узле и причина rejected-коммита ворот, чьё действие ведёт в узел.
// Чтение ничего не пишет; повреждённая цепочка падает до проекции.
func (s Store) StageHumanNote(task, id, node string) (string, error) {
	if !attemptPattern.MatchString(id) || !stagePattern.MatchString(node) {
		return "", fmt.Errorf("stage: нужны точная попытка и узел маршрута")
	}
	t, err := s.openTask(task, false)
	if err != nil {
		return "", err
	}
	defer t.close()
	ledger, dir, err := t.loadStage(task, id, false)
	if dir != nil {
		defer dir.Close()
	}
	if err != nil {
		return "", err
	}
	return humanRewindNote(ledger.events, node, false), nil
}

// humanRewindNote выводит проекцию указания одним проходом по событиям.
// Rejected-ворота фиксируются на своём узле, но адресованы цели перехода,
// поэтому управляют записью события цели, а не чужие события других узлов.
// Служебная причина нужна для дедупликации, а в промпт её не передают.
func humanRewindNote(events []StageEvent, node string, includeServiceReason bool) string {
	note := ""
	for _, event := range events {
		row := event.Data
		kind := stringField(row, "kind")
		action, _ := row["action"].(record)
		if addressedNote(row, kind, action, node) {
			note = stringField(row, "reason")
			continue
		}
		if stringField(row, "node") != node {
			continue
		}
		switch {
		case kind == "human-rewind":
			// Возврат с actor принадлежит движку (восстановление инструментации),
			// а не человеку: его причина не становится человеческим словом.
			if _, engine := row["actor"]; !engine {
				note = stringField(row, "reason")
				if !includeServiceReason && note == EmptyHumanRewindReason {
					note = ""
				}
			}
		case kind == "commit" && stringField(row, "reason") == RecoveryCommitReason:
			// Коммит восстановления не исполнял узел и указание не отрабатывал.
		case slices.Contains(closingKinds, kind):
			note = ""
		}
	}
	return note
}

// addressedNote распознаёт rejected-коммит ворот, адресованный данному узлу.
// Причина живёт только в событии commit: отдельный mutable gate-comment
// переживает reset-проекцию не дольше одного resume и источником быть не может.
func addressedNote(row record, kind string, action record, node string) bool {
	if kind != "commit" || stringField(row, "outcome") != "rejected" {
		return false
	}
	if stringField(row, "reason") == "" {
		return false
	}
	return stringField(action, "rewind") == node || stringField(action, "next") == node
}
