package engine

import (
	"encoding/json"
	"fmt"
	"time"

	"grigdesk.local/tools/utilities/factory/internal/state"
)

// staleExecutionReason — машинная причина отказа запуска для проекции и карточки.
// Карточка показывает «запуск отклонён» вместо вечного «запускается».
const staleExecutionReason = "stale_execution"

// resolveOpenExecutions решает судьбу незакрытых исполнений прежнего запуска.
// Холд, который прежний живой движок осознанно передал человеку, остаётся
// отказом с маркером START_REFUSED в проекции. Иначе живость исполнителя
// проверяется по записям control и /proc: мёртвый исполнитель получает честное
// закрытие runner_lost и обычный путь resume продолжается без отказа.
func (e execution) resolveOpenExecutions(
	visit commandVisit, open, heldVisits map[string]bool, started map[string]state.LifecycleEvent,
) (int, error) {
	for id := range open {
		if event, ok := started[id]; ok && heldVisits[eventString(event.Data, "nodeVisitId")] {
			return e.refuseStart()
		}
	}
	executor, err := e.request.Store.InspectStageExecutor(e.attempt.Task, e.attempt.ID, visit.key)
	if err != nil {
		return 78, err
	}
	if executor.Verdict != state.ExecutorLost {
		return e.refuseStart()
	}
	if err := e.recordLostExecutions(started, executor); err != nil {
		return 78, err
	}
	writeRouteLog(e.request, fmt.Sprintf(
		"%s: runner_lost — исполнитель запуска %s (эпоха %d) не найден, исполнение закрыто",
		visit.key, executor.RunID, executor.Epoch))
	return 0, nil
}

// refuseStart пишет маркер отказа в проекцию и возвращает код отказа запуска.
// Карточка читает маркер, пока оркестратора нет, и показывает причину вместо
// вечного «запускается»; prepare следующего запуска маркер стирает.
func (e execution) refuseStart() (int, error) {
	if err := e.project(state.ProjectionField{Key: "START_REFUSED", Value: staleExecutionReason}); err != nil {
		return 78, err
	}
	return 75, fmt.Errorf("исход предыдущего запуска не подтверждён")
}

// markHumanHold фиксирует в lifecycle осознанную передачу незакрытого исполнения
// человеку: движок жив и сам отказался продолжать поверх неподтверждённого исхода.
// Наличие этой записи при resume отличает такой холд от смерти дерева прежнего
// запуска, после которой исполнение можно честно закрыть и продолжить попытку.
// Холд привязан к визиту узла: схема human_intervention не несёт id исполнения.
func (e execution) markHumanHold(visit commandVisit) error {
	draft := e.lifeDraft(visit, "human_intervention_started", lifeID("sp"), map[string]any{
		"reasonCode": "manual_resume_required", "evidenceSha256": nil,
	})
	return e.writeLifeDraft(draft)
}

// heldVisits выбирает визиты, которые прежний движок уже передал человеку.
// Возвращается множество идентификаторов из записей human_intervention_started.
func heldVisits(history []state.LifecycleEvent) map[string]bool {
	held := make(map[string]bool)
	for _, event := range history {
		if event.Data["kind"] != "human_intervention_started" {
			continue
		}
		if id, _ := event.Data["nodeVisitId"].(string); id != "" {
			held[id] = true
		}
	}
	return held
}

// recordLostExecutions дозаписывает честное закрытие за каждое открытое
// исполнение прежнего запуска. Писать нужно ровно один раз: идемпотентность
// даёт сам журнал (исполнение с закрытием больше не открыто), а повтор
// AppendLifecycle с тем же eventId подтверждается без второй записи.
func (e execution) recordLostExecutions(
	started map[string]state.LifecycleEvent, executor state.StageExecutor,
) error {
	for _, event := range started {
		draft, err := lostExecutionDraft(event, executor, time.Now())
		if err != nil {
			return err
		}
		raw, err := json.Marshal(draft)
		if err != nil {
			return err
		}
		if _, err := e.request.Store.AppendLifecycle(e.attempt.Task, e.attempt.ID, raw, 0); err != nil {
			return err
		}
	}
	return nil
}

// lostExecutionDraft строит событие node_execution_finished поверх конверта старта.
// Scope прежнего исполнения сохраняется полностью: смена сессии, визита или span
// разорвала бы проверку родительских scope журнала. Идентификатор события
// производный от хэша старта, поэтому повторное закрытие совпадёт байтами.
func lostExecutionDraft(
	started state.LifecycleEvent, executor state.StageExecutor, now time.Time,
) (map[string]any, error) {
	row := started.Data
	if row["kind"] != "node_execution_started" || row["nodeExecutionId"] == nil {
		return nil, fmt.Errorf("lifecycle: закрытие требует события старта исполнения")
	}
	draft := eventDraft(row)
	draft["eventId"] = "ev_" + lifecycleDigest("node_execution_finished:runner_lost:" + started.Hash)[:32]
	draft["kind"] = "node_execution_finished"
	draft["at"] = now.UTC().Format(lifecycleTime)
	draft["details"] = lostExecutionDetails(row, executor, now)
	return draft, nil
}

// eventDraft копирует конверт события журнала без полей цепочки.
// Поля sequence, previousEventHash и eventHash принадлежат writer.
func eventDraft(event map[string]any) map[string]any {
	draft := make(map[string]any, len(event))
	for key, value := range event {
		if key == "sequence" || key == "previousEventHash" || key == "eventHash" {
			continue
		}
		draft[key] = value
	}
	return draft
}

// lostExecutionDetails собирает детали закрытия по схеме node_execution_finished.
// Длительность считается по времени старта события: монотонных часов того
// процесса больше нет. Продукта запуска нет, бюджет повторов не тратится.
func lostExecutionDetails(
	started map[string]any, executor state.StageExecutor, now time.Time,
) map[string]any {
	at, _ := time.Parse(lifecycleTime, eventString(started, "at"))
	duration := now.Sub(at).Milliseconds()
	if duration < 0 {
		duration = 0
	}
	text := fmt.Sprintf("исполнитель запуска %s (эпоха %d) не подтверждён живым процессом: %s",
		executor.RunID, executor.Epoch, lostExecutorDetail(executor))
	return map[string]any{
		"status": "interrupted", "reasonCode": "runner_lost",
		"reasonTextSha256": lifecycleDigest(text),
		"durationMs":       duration, "durationFidelity": "wall",
		"evidenceSha256": nil, "retryBudgetAfter": 0,
		"productOutcome": nil, "productOutcomeSource": "none", "productVerdictHash": nil,
		"finalRunId": executor.RunID,
	}
}

// lostExecutorDetail описывает основания вывода человеческим текстом.
// Текст попадает в журнал закрытия только как digest причины.
func lostExecutorDetail(executor state.StageExecutor) string {
	if len(executor.Found) != 0 || len(executor.Owners) != 0 {
		return fmt.Sprintf("владельцы из runner-processes %v, цензура /proc нашла %v",
			executor.Owners, executor.Found)
	}
	return "записей runner-processes нет, цензура /proc не нашла процесс с маркерами запуска"
}

// eventString читает строковое поле проверенного события журнала.
// Значения журнала приходят декодированными с числами json.Number.
func eventString(value map[string]any, key string) string {
	text, _ := value[key].(string)
	return text
}
