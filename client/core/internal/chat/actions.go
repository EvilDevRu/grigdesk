package chat

// Action не содержит команд и вывода. Якорь позволяет совместить текстовый
// шаг с самостоятельной репликой из истории, не дублируя её содержимое.
type Action struct {
	Title   string `json:"title"`
	Status  string `json:"status"`
	At      int64  `json:"at"`
	Anchor  string `json:"anchor"`
	Dropped int    `json:"dropped"`
}

// Без структурированного подтверждения инструмент остаётся нейтральным.
// Ненулевой код приоритетнее общей отметки об успешном получении результата.
func resultStatus(step Step) string {
	if step.ExitCode != nil && *step.ExitCode != 0 || step.OK != nil && !*step.OK {
		return "failed"
	}
	if step.OK != nil || step.ExitCode != nil {
		return "done"
	}
	return ""
}

// Исполнитель может дослать подробности вызова или обновить результат.
// Сохраняем место первого показа. Без идентификатора каждый вызов самостоятелен.
func actions(steps []Step) []Action {
	rows := make([]Action, 0, len(steps))
	byID := make(map[string]int)
	for _, step := range steps {
		switch step.Kind {
		case "tool":
			name, _ := step.Activity()
			if index, found := byID[step.ID]; found {
				if name != "" {
					rows[index].Title = name
				}
				if rows[index].At == 0 {
					rows[index].At = step.At
				}
				continue
			}
			if step.ID != "" {
				byID[step.ID] = len(rows)
			}
			rows = append(rows, Action{
				Title: name,
				At:    step.At,
			})
		case "res":
			if index, found := byID[step.ID]; found {
				rows[index].Status = resultStatus(step)
			}
		case "text":
			if step.ID != "" {
				rows = append(rows, Action{
					Anchor: step.ID,
					At:     step.At,
				})
			}
		case "note":
			if step.Truncated && step.Dropped > 0 {
				rows = append(rows, Action{Dropped: step.Dropped})
			}
		}
	}
	return rows
}
