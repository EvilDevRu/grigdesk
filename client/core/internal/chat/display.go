package chat

import (
	"encoding/json"
	"io/fs"
	"strings"
	"unicode"
)

// Пути берём исключительно из структурированных шагов инструмента.
// Текст ответа, команды и адреса прикреплённых файлов не дают навигации.
func changedFiles(steps []Step) string {
	var paths []string
	seen := map[string]bool{}
	for _, step := range steps {
		var files []string
		if step.Kind != "tool" || len(step.Files) == 0 || json.Unmarshal(step.Files, &files) != nil {
			continue
		}
		for _, file := range files {
			file = strings.TrimPrefix(file, "./")
			name := strings.TrimPrefix(file, "/")
			if seen[file] || len(file) > 4096 || !fs.ValidPath(name) || name == "." ||
				strings.IndexFunc(name, unicode.IsControl) >= 0 ||
				strings.Contains("/"+name+"/", "/.git/") || strings.Contains("/"+name+"/", "/.state/") {
				continue
			}
			paths = append(paths, file)
			seen[file] = true
			if len(paths) == 400 {
				return strings.Join(paths, "\n")
			}
		}
	}
	return strings.Join(paths, "\n")
}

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
	m.Changed = ""
	if m.Role == "assistant" {
		m.Changed = changedFiles(m.Steps)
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
