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

// HistoryRow отделяет модель ленты от записи хранилища. Даже новые поля
// ответа сервера не станут доступны в QML без явного выбора здесь.
type HistoryRow struct {
	Interrupted  bool         `json:"interrupted"`
	Role         string       `json:"role"`
	Text         string       `json:"text"`
	SentAt       int64        `json:"sentAt"`
	StartedAt    int64        `json:"startedAt"`
	RunID        string       `json:"runId"`
	BlockID      string       `json:"blockId"`
	MessageID    string       `json:"messageId,omitempty"`
	InTurn       bool         `json:"inTurn,omitempty"`
	Intermediate bool         `json:"intermediate"`
	Stopped      bool         `json:"stopped"`
	Provider     string       `json:"provider"`
	Model        string       `json:"modelName"`
	ActualModel  string       `json:"actualModel"`
	Changed      string       `json:"changed"`
	Files        []string     `json:"files"`
	Actions      []Action     `json:"actions"`
	Results      []ResultLink `json:"results"`

	MediaFiles map[int]MediaFile `json:"mediaFiles,omitempty"`
}

// Public передаёт автора этой реплики независимо от текущих настроек чата.
// Сервер при чтении восстанавливает шаги до границы каждого закрытого блока.
// Только appendFinal снимает kind блока. У старых записей шаги сами отмечали итог.
func (m Message) Public() HistoryRow {
	row := HistoryRow{
		Role:    m.Role,
		Text:    m.Text,
		SentAt:  m.SentAt,
		Files:   make([]string, 0, len(m.Attachments)),
		Actions: []Action{},
	}
	if row.SentAt == 0 {
		row.SentAt = m.At
	}
	for _, file := range m.Attachments {
		if name := strings.TrimSpace(file.Name); name != "" {
			if source := mediaAttachment(file.File, name); source.Path != "" {
				if row.MediaFiles == nil {
					row.MediaFiles = make(map[int]MediaFile)
				}
				row.MediaFiles[len(row.Files)] = source
			}
			row.Files = append(row.Files, name)
		}
	}
	if m.Role != "assistant" && m.Role != "error" {
		if m.Kind == "in-turn" && m.RunID != "" {
			row.RunID = m.RunID
			row.MessageID = m.MessageID
			row.InTurn = true
		}
		return row
	}

	row.RunID = m.RunID
	row.BlockID = m.BlockID
	row.StartedAt = m.StartedAt
	row.Stopped = m.Stopped
	row.Interrupted = m.InterruptedBy == "server_shutdown"
	row.Model = m.Model
	row.ActualModel = m.ActualModel
	if m.ModelRef != nil {
		row.Provider = m.ModelRef.Provider
		if m.ModelRef.Model != "" {
			row.Model = m.ModelRef.Model
		}
	}
	row.fillStart(m.Steps)
	row.Actions = actions(m.Steps, false)
	if m.Role == "assistant" {
		row.Changed = changedFiles(m.Steps)
		row.Results = extractResults(m.Text)
		snapshot := m.ServerCanonical && m.BlockID != "" && m.TurnID == "" && len(m.Steps) > 0
		row.Intermediate = m.Kind == "assistant-block" && m.FinalID == "" && !m.Stopped &&
			len(m.Attachments) == 0 && (m.Steps == nil || snapshot)
	}
	return row
}

// Старые ответы могут содержать модель и время только в шаге начала.
// Не подставляем данные из текущей настройки или время произвольного инструмента.
func (row *HistoryRow) fillStart(steps []Step) {
	for _, step := range steps {
		if step.Kind != "start" {
			continue
		}
		if row.StartedAt == 0 && step.At > 0 {
			row.StartedAt = step.At
		}
		if row.Model == "" && row.ActualModel == "" {
			var model string
			if json.Unmarshal(step.Model, &model) == nil {
				row.Model = model
			}
		}
		break
	}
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
