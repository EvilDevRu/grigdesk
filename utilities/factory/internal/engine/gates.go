package engine

import (
	"strings"

	"grigdesk.local/tools/utilities/factory/internal/state"
)

// Имена решения не зависят от runKey маршрута. Заключение ревьюера
// (decisions.review) не является одобрением плана или результата.
var gateNames = map[string]string{
	"gate_plan": "plan", "gate_cause": "cause", "gate_accept": "acceptance",
}

// Задача может получить новую попытку с тем же файлом проекции.
// Только ворота текущего маршрута получают исходное состояние.
func (e execution) initialGates() []state.ProjectionField {
	var fields []state.ProjectionField
	nodes, _ := e.bundle.Machine["nodes"].([]any)
	for _, raw := range nodes {
		node, _ := raw.(map[string]any)
		if node["executor"] == "gate" {
			id, _ := node["id"].(string)
			fields = append(fields, e.gateFields(id, "pending", "")...)
		}
	}
	return fields
}

// gateFields меняет обе записи решения вместе с их комментариями.
// Пока ворота ждут ответа, в контексте следующего этапа нет принятого решения.
func (e execution) gateFields(id, status, comment string) []state.ProjectionField {
	node := e.findNode(id)
	key, _ := node["runKey"].(string)
	if node["executor"] != "gate" || gateNames[id] == "" || key == "" {
		return nil
	}
	alias := strings.ToUpper(gateNames[id]) + "_DECISION"
	decision := status
	if status == "waiting" {
		decision = "pending"
	}
	return []state.ProjectionField{
		{Key: key, Value: status}, {Key: key + "_COMMENT", Value: comment},
		{Key: alias, Value: decision}, {Key: alias + "_COMMENT", Value: comment},
	}
}

// Повтор после ворот сохраняет одобрение. Возврат через ворота сбрасывает
// только решения затронутых узлов, включая возврат по дуге самого маршрута.
func (e execution) resetGates(reset []any) []state.ProjectionField {
	var fields []state.ProjectionField
	for _, raw := range reset {
		id, _ := raw.(string)
		if gateNames[id] != "" {
			fields = append(fields, e.gateFields(id, "pending", "")...)
		}
	}
	return fields
}

// waitAtGate публикует pause в доверенном ledger, затем отражает его в витрине.
// Повторный resume на ожидающем узле не открывает второй visit.
func (e execution) waitAtGate(cursor state.StageSnapshot, key string) (int, error) {
	if _, err := e.request.Store.PauseStage(e.attempt.Task, e.attempt.ID, cursor,
		"human gate: "+cursor.CurrentNode); err != nil {
		return projectResult(err)
	}
	fields := e.gateFields(cursor.CurrentNode, "waiting", "")
	if len(fields) == 0 {
		fields = append(fields, state.ProjectionField{Key: key, Value: "waiting"})
	}
	fields = append(fields, state.ProjectionField{Key: "STALLED_HUMAN", Value: "1"})
	return projectResult(e.project(fields...))
}
