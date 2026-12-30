package state

import (
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"strconv"
	"strings"
	"time"
)

type StageCommit struct {
	Task, Attempt, Node, Outcome, ExpectedHead string
	ExpectedSequence                           int64
	Reason, FailureOwner, GateActor            string
	Verdict                                    map[string]any
	RewindLimit, NoProgressLimit, TargetBudget int64
	LoopMaxRounds                              int64
}

type stagePublisher func(*os.Root, string, []byte, fsMode, bool) error

const EvidenceRejectionPrefix = "сторож отверг сдачу — "
const ExhaustedReasonPrefix = "исчерпан бюджет повторов: "

// EvidenceRejectionReason сохраняет диагноз для replay и однострочного журнала.
// Управляющие символы заменяются, а длина ограничивается форматом stage ledger.
func EvidenceRejectionReason(diagnostic string) string {
	text := diagnosticLine(diagnostic)
	if text == "" {
		text = "проверка доказательств профиля завершилась отказом"
	}
	return boundedReason(EvidenceRejectionPrefix + text)
}

// Комментарий исполнителя не может стать служебной записью восстановления.
// Пустой пропуск допустим и не получает вымышленного объяснения.
func SkippedReason(comment string) string {
	text := diagnosticLine(comment)
	if text == RecoveryCommitReason {
		return ""
	}
	return boundedReason(text)
}

// Одна строка подходит и для журнала, и для плоской проекции.
// Разделители строк и управляющие символы не создают дополнительных записей.
func diagnosticLine(diagnostic string) string {
	text := strings.Map(func(char rune) rune {
		if char < 32 || char == 127 || char == '\u2028' || char == '\u2029' {
			return ' '
		}
		return char
	}, diagnostic)
	return strings.TrimSpace(text)
}

func boundedReason(text string) string {
	reason := []rune(text)
	if len(reason) > maxReasonRunes {
		return string(reason[:maxReasonRunes-1]) + "…"
	}
	return string(reason)
}

// InitStage создаёт первый cursor закреплённого маршрута.
// Уже проверенная цепочка возвращается без добавления повторного init.
func (s Store) InitStage(task, id string) (StageSnapshot, error) {
	if !attemptPattern.MatchString(id) {
		return StageSnapshot{}, fmt.Errorf("stage: нужна точная попытка")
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
	if err == nil {
		return ledger.snapshot(), nil
	}
	if !errors.Is(err, ErrStageAbsent) || dir == nil {
		return StageSnapshot{}, err
	}
	event := ledger.identity()
	maps.Copy(event, record{
		"sequence": json.Number("0"), "at": time.Now().UTC().Format(time.RFC3339),
		"kind": "init", "node": ledger.entry, "outcome": nil, "reason": nil,
		"action": record{"next": ledger.entry}, "previousEventHash": nil,
		"before": nil, "after": makeCursor("ready", ledger.entry, nil, nil, nil),
	})
	return ledger.append(dir, event, false, publishFile)
}

// CommitStage атомарно подтверждает исход текущего узла на проверенном head.
// Действие берётся из закреплённой модели, а не из внешней проекции.
func (s Store) CommitStage(input StageCommit) (StageSnapshot, error) {
	return s.commitStage(input, publishFile)
}

// commitStage сохраняет порядок filesystem effects независимо от реализации writer.
// В тесте реальный publisher можно остановить на выбранной границе, не меняя production argv.
func (s Store) commitStage(input StageCommit, publish stagePublisher) (StageSnapshot, error) {
	if !attemptPattern.MatchString(input.Attempt) || !digestPattern.MatchString(input.ExpectedHead) ||
		input.ExpectedSequence < 0 || !stagePattern.MatchString(input.Node) || input.GateActor != "" {
		return StageSnapshot{}, fmt.Errorf("stage: нужны exact attempt и expected head")
	}
	t, err := s.openTask(input.Task, true)
	if err != nil {
		return StageSnapshot{}, err
	}
	defer t.close()
	ledger, dir, err := t.loadStage(input.Task, input.Attempt, true)
	if dir != nil {
		defer dir.Close()
	}
	if err != nil {
		return StageSnapshot{}, err
	}
	current := ledger.snapshot()
	if current.Sequence != input.ExpectedSequence || current.HeadEventHash != input.ExpectedHead ||
		current.CurrentNode != input.Node || current.State == "stopped" {
		return StageSnapshot{}, fmt.Errorf("%w: FACTORY_ERROR=stale_stage", ErrConflict)
	}
	event, err := ledger.makeCommit(input)
	if err != nil {
		return StageSnapshot{}, err
	}
	return ledger.append(dir, event, true, publish)
}

// makeCommit строит документ очередного события без побочных операций.
// Before и родительский хэш принадлежат тому же snapshot под lock.
func (l stageLedger) makeCommit(input StageCommit) (record, error) {
	selected, err := l.bundle.Transition(input.Node, input.Outcome, input.FailureOwner)
	if err != nil {
		return nil, err
	}
	action := selected["action"]
	if input.Outcome == "failed" && input.FailureOwner == "human" &&
		strings.HasPrefix(input.Reason, EvidenceRejectionPrefix) {
		// Причину назначает хост в receipt. Отчёт агента влияет только на его вердикт.
		action = record{"stop": "human"}
	}
	before, _ := l.pointer["cursor"].(record)
	event := l.identity()
	next := input.ExpectedSequence + 1
	maps.Copy(event, record{
		"at": time.Now().UTC().Format(time.RFC3339), "sequence": json.Number(strconv.FormatInt(next, 10)),
		"kind": "commit", "node": input.Node, "outcome": input.Outcome, "reason": nil,
		"action": action, "previousEventHash": input.ExpectedHead, "before": before,
	})
	if input.Reason != "" {
		event["reason"] = input.Reason
	}
	if input.GateActor != "" {
		event["actor"] = input.GateActor
	}
	if input.Verdict != nil {
		event["verdict"] = input.Verdict
	}
	if err := l.assignRewindPolicy(event, input); err != nil {
		return nil, err
	}
	after, err := l.deriveCursor(event, before, next)
	if err != nil {
		return nil, err
	}
	event["after"] = after
	if err := l.validateEvent(event, before, input.ExpectedHead, next); err != nil {
		return nil, err
	}
	return event, nil
}

// append публикует raw event до перестановки runtime pointer.
// Сбой между фазами оставляет проверяемую цепочку для отдельного reconcile.
func (l stageLedger) append(
	dir *os.Root, event record, initialized bool, publish stagePublisher,
) (StageSnapshot, error) {
	raw, err := indentRecord(event)
	if err != nil {
		return StageSnapshot{}, err
	}
	hash := digestOf(raw)
	name := fmt.Sprintf("event.%020d.%s.json", len(l.events), hash)
	if err := publish(dir, name, raw, immutableMode, false); err != nil {
		return StageSnapshot{}, err
	}
	runtime := l.runtimeFrom(StageEvent{Raw: raw, Hash: hash, Data: event})
	if err := writeRuntimePointerWith(dir, runtime, initialized, publish); err != nil {
		return StageSnapshot{}, err
	}
	l.pointer = runtime
	return l.snapshot(), nil
}

// writeRuntimePointer публикует checksum только для уже принятого cursor.
// Событие и указатель синхронизируются отдельными физическими операциями.
func writeRuntimePointer(dir *os.Root, runtime record, initialized bool) error {
	return writeRuntimePointerWith(dir, runtime, initialized, publishFile)
}

// writeRuntimePointerWith кодирует тот же envelope для каждого publisher.
// Внешний writer не получает готовую .pipeline как подтверждение результата.
func writeRuntimePointerWith(dir *os.Root, runtime record, initialized bool, publish stagePublisher) error {
	checksum, err := compactRecord(runtime)
	if err != nil {
		return err
	}
	pointer, err := indentRecord(record{"runtime": runtime, "checksum": digestOf(checksum)})
	if err != nil {
		return err
	}
	return publish(dir, "runtime.json", pointer, immutableMode, initialized)
}
