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

// StageNote сохраняет автора рядом с текстом. Пустое поле у прежних
// решений соответствует человеку и не даёт этого статуса арбитру.
type StageNote struct {
	Text  string
	Actor string
}

// StageHumanNote возвращает только текст человека. Указание арбитра
// доступно вместе с его авторством через StageInstruction.
func (s Store) StageHumanNote(task, id, node string) (string, error) {
	note, err := s.StageInstruction(task, id, node)
	if note.Actor != "" {
		return "", err
	}
	return note.Text, err
}

// StageInstruction читает последнее указание из подтверждённой цепочки.
// Источник — возврат на сам узел либо отклонение на воротах с переходом к нему.
func (s Store) StageInstruction(task, id, node string) (StageNote, error) {
	if !attemptPattern.MatchString(id) || !stagePattern.MatchString(node) {
		return StageNote{}, fmt.Errorf("stage: нужны точная попытка и узел маршрута")
	}
	t, err := s.openTask(task, false)
	if err != nil {
		return StageNote{}, err
	}
	defer t.close()
	ledger, dir, err := t.loadStage(task, id, false)
	if dir != nil {
		defer dir.Close()
	}
	if err != nil {
		return StageNote{}, err
	}
	return rewindNote(ledger.events, node, false), nil
}

// rewindNote выводит проекцию указания одним проходом по событиям.
// Rejected-ворота фиксируются на своём узле, но адресованы цели перехода,
// поэтому управляют записью события цели, а не чужие события других узлов.
// Служебная причина нужна для дедупликации, а в промпт её не передают.
func rewindNote(events []StageEvent, node string, includeServiceReason bool) StageNote {
	var note StageNote
	for _, event := range events {
		row := event.Data
		kind := stringField(row, "kind")
		action, _ := row["action"].(record)
		actor := stringField(row, "actor")
		if addressedNote(row, kind, action, node) {
			note = StageNote{Text: stringField(row, "reason"), Actor: actor}
			continue
		}
		if stringField(row, "node") != node {
			continue
		}
		switch {
		case kind == "human-rewind":
			// Восстановление инструментации не меняет указание исполнителю.
			if actor == "" || actor == ArbiterActor {
				note = StageNote{Text: stringField(row, "reason"), Actor: actor}
				if !includeServiceReason && note.Text == EmptyHumanRewindReason {
					note = StageNote{}
				}
			}
		case kind == "commit" && stringField(row, "reason") == RecoveryCommitReason:
			// Коммит восстановления не исполнял узел и указание не отрабатывал.
		case slices.Contains(closingKinds, kind):
			note = StageNote{}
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
