package chat

import "strings"

// Public формирует копию для истории без локальных ссылок и служебных шагов.
// Полная реплика остаётся у хранилища и не меняется при повторном чтении.
func (m Message) Public() Message {
	names := make([]string, 0, len(m.Attachments))
	for _, file := range m.Attachments {
		names = append(names, file.Name)
	}
	var tools []string
	for _, step := range m.Steps {
		if step.Kind == "tool" && step.Name != "" {
			tools = append(tools, step.Name)
			if len(tools) == 20 {
				break
			}
		}
	}
	m.Steps = nil
	m.Tools = strings.Join(tools, "  ·  ")
	m.Attachments = nil
	m.Files = strings.Join(names, ", ")
	return m
}

// Activity оставляет текст публичного шага или имя инструмента для строки прогресса.
// Ограничение по символам сохраняет UTF-8 даже при длинном ответе.
func (step Step) Activity() (string, bool) {
	var text string
	switch step.Kind {
	case "tool":
		text = step.Name
	case "text", "note":
		text = strings.TrimSpace(step.Text)
	default:
		return "", false
	}
	if runes := []rune(text); len(runes) > 320 {
		text = string(runes[:320]) + "…"
	}
	return text, true
}
