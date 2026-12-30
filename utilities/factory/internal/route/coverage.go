package route

import (
	"slices"
)

type AgentStage struct {
	Node, Key string
}

// AgentFilesystem возвращает файловую политику точного agent-узла бандла.
// Редактор использует тот же cwd нативного каталога, что и запуск.
func (b MachineBundle) AgentFilesystem(node string) (string, bool) {
	item := b.model.nodes[node]
	if item["executor"] != "agent" {
		return "", false
	}
	filesystem := textValue(objectValue(item["policy"])["filesystem"])
	return filesystem, filesystem != ""
}

// AgentStages возвращает точные узлы и ключи нужных цепочек у проверенного бандла.
// Пустой узел означает весь маршрут, иначе обход включает next и rewind всех исходов.
func (b MachineBundle) AgentStages(node string) []AgentStage {
	var stages []AgentStage
	for _, id := range b.ReachableNodes(node) {
		item := b.model.nodes[id]
		if item["executor"] == "agent" {
			stages = append(stages, AgentStage{Node: id, Key: textValue(item["runKey"])})
		}
	}
	return stages
}

// ReachableNodes перечисляет узлы закреплённого графа со всеми допустимыми возвратами.
// Планирование и допуск исполнителей используют одну и ту же границу достижимости.
func (b MachineBundle) ReachableNodes(node string) []string {
	model := b.model
	pending := []string{node}
	if node == "" {
		pending = slices.Clone(model.orderedIDs)
	}
	visited := make(map[string]bool)
	for len(pending) > 0 {
		id := pending[len(pending)-1]
		pending = pending[:len(pending)-1]
		if visited[id] {
			continue
		}
		visited[id] = true
		item := model.nodes[id]
		for _, field := range []string{"on", "onFailure"} {
			for _, value := range objectValue(item[field]) {
				action := objectValue(value)
				for _, key := range []string{"next", "rewind"} {
					if target := textValue(action[key]); target != "" {
						pending = append(pending, target)
					}
				}
			}
		}
	}
	return sortedKeys(visited)
}
