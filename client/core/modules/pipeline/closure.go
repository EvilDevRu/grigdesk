package pipeline

import "encoding/json"

// Closure описывает последствия закрытия для показанного окружения.
// Повторное чтение должно вернуть те же условия, включая порт стенда.
type Closure struct {
	Kind   string `json:"kind"`
	Shared bool   `json:"shared"`
	Port   string `json:"port"`
}

// Общий стенд остаётся у проекта даже при известном порте. После сбоя
// подъёма у попытки могут остаться ресурсы ещё до появления адреса.
func (g graph) closure() *Closure {
	if g.ReadOnly == nil || *g.ReadOnly || g.HoldPending || g.CleanupAction != nil {
		return nil
	}
	if g.WorkspaceMode != "shared" && g.WorkspaceMode != "isolated" {
		return nil
	}

	result := &Closure{
		Kind:   "close",
		Shared: g.WorkspaceMode == "shared",
		Port:   g.FePort.String(),
	}
	if result.Shared {
		return result
	}

	if result.Port != "" && !g.validStandPort() {
		return nil
	}
	if result.Port != "" || g.Sandbox != nil {
		result.Kind = "down"
	}

	return result
}

func (q Query) closing() bool {
	return q.Kind == "close" || q.Kind == "down"
}

// Архивировать можно и выполненный маршрут. Даже при совпадении журнала
// сверяем стенд и живой процесс, чтобы снос не подменял обычное закрытие.
func (q Query) canClose(card *Card) bool {
	return !card.Live && !card.ReadOnly && !card.Preparing && card.Blocked == "" &&
		card.Closure != nil && q.Closure != nil && *card.Closure == *q.Closure &&
		q.Kind == card.Closure.Kind && (card.Terminal == "" || closedAttempt(card.Terminal))
}

func closedAttempt(result string) bool {
	return result == "completed" || result == "abandoned"
}

// Поле attempt в квитанции содержит итог, а не идентификатор попытки.
// Массив архива может быть пуст, если файлы уже перенёс сам профиль.
func (q Query) closeReceipt(reply []byte) Page {
	var result struct {
		OK            bool
		Archived      []string
		Attempt       string
		WorkspaceMode string
	}
	if json.Unmarshal(reply, &result) != nil || !result.OK || result.Archived == nil ||
		!closedAttempt(result.Attempt) {
		return Page{Error: "pipeUnconfirmed"}
	}
	if q.Kind == "down" {
		return Page{Notice: "pipeStandRemoved"}
	}
	if result.WorkspaceMode == "shared" && q.Closure.Shared ||
		result.WorkspaceMode == "isolated" && !q.Closure.Shared {
		return Page{Notice: "pipeClosed"}
	}
	return Page{Error: "pipeUnconfirmed"}
}
