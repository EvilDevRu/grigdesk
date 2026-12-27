package chat

import (
	"strconv"
	"strings"
	"unicode/utf8"
)

// Action разделяет короткую подпись вызова и опубликованный текст команды
// для раскрытия. Вывод и исходные аргументы в строку не попадают. Якорь
// позволяет совместить текстовый шаг с самостоятельной репликой из истории,
// не дублируя её содержимое.
type Action struct {
	Title          string   `json:"title"`
	Key            string   `json:"key,omitempty"`
	Detail         string   `json:"detail"`
	Command        string   `json:"command,omitempty"`
	Image          string   `json:"image,omitempty"`
	Status         string   `json:"status"`
	At             int64    `json:"at"`
	Anchor         string   `json:"anchor"`
	Dropped        int      `json:"dropped"`
	CommandPolicy  string   `json:"commandPolicy,omitempty"`
	Changes        []Change `json:"changes,omitempty"`
	Files          []string `json:"files,omitempty"`
	ChangeKind     string   `json:"changeKind,omitempty"`
	Added          int      `json:"added,omitempty"`
	Removed        int      `json:"removed,omitempty"`
	Truncated      bool     `json:"truncated,omitempty"`
	OmittedChanges int      `json:"omittedChanges,omitempty"`
}

// Служебное предупреждение переносим только по известному коду. Клиент
// переводит его сам, текст и аргументы из серверной заметки не публикуются.
func (step Step) commandPolicy() string {
	if step.Kind == "note" && step.Label == "commandPolicy" {
		switch step.ReasonCode {
		case "ssh", "db", "unparsed", "unrequested":
			return step.ReasonCode
		}
	}
	return ""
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

// Detail оставляет от аргументов вызова только публичный заголовок: имя файла,
// первую строку команды, запрос или вопрос. Сериализованные аргументы MCP-инструментов
// и встроенные картинки в заголовок не попадают.
func (step Step) Detail() string {
	if encodedImage(strings.TrimSpace(step.Title)) {
		return ""
	}
	title := cut(step.Title, 200)
	if title == "" || title == step.Name || strings.HasSuffix(step.Name, "__"+title) ||
		strings.HasPrefix(title, "{") || strings.HasPrefix(title, "[") {
		return ""
	}
	return title
}

// cut ограничивает строку по символам, сохраняя UTF-8 даже для длинного заголовка.
func cut(text string, limit int) string {
	text = strings.TrimSpace(text)
	if text == "" {
		return ""
	}
	if utf8.RuneCountInString(text) <= limit {
		return text
	}
	runes := []rune(text)
	return strings.TrimRight(string(runes[:limit]), " ") + "…"
}

// Сервер публикует команду отдельно от описания и аргументов инструмента.
// Сохраняем отступы и переводы строк, в том числе в многострочных скриптах.
func (step Step) shellCommand() string {
	if step.Name != "Bash" && step.Lang != "bash" || strings.TrimSpace(step.Command) == "" {
		return ""
	}
	return step.Command
}

// updateTool переносит поздние подробности того же вызова в существующую
// строку: заголовок, файлы и патч обновляются, место и время не меняются.
func updateTool(row *Action, step Step) {
	if name, _ := step.Activity(); name != "" {
		row.Title = name
	}
	if detail := step.Detail(); detail != "" {
		row.Detail = detail
	}
	if command := step.shellCommand(); command != "" {
		row.Command = command
	}
	if image := actionImage(step); image != "" {
		row.Image = image
	}
	if files := actionFiles(step); len(files) > 0 {
		row.Files = files
	}
	if changes := stepChanges(step); len(changes) > 0 {
		summarizeChanges(row, changes, step.OmittedChanges)
	} else if step.OmittedChanges > 0 {
		summarizeChanges(row, row.Changes, step.OmittedChanges)
	}
	if row.At == 0 {
		row.At = step.At
	}
}

// actionKey даёт строке действий ключ раскрытия диффа. Вызов без идентификатора
// различается по времени и имени: такие записи остаются самостоятельными строками
// и раскрываются по нажатию, а не показывают мёртвый шеврон.
func actionKey(step Step) string {
	if step.ID != "" {
		return step.ID
	}
	return "at:" + strconv.FormatInt(step.At, 10) + ":" + step.Name
}

// newTool создаёт самостоятельную строку для нового вызова. Одинаковые имена
// без общего идентификатора не объединяются: пользователь видит каждый вызов.
func newTool(name string, step Step) Action {
	action := Action{
		Title:   name,
		Key:     actionKey(step),
		Detail:  step.Detail(),
		Command: step.shellCommand(),
		Image:   actionImage(step),
		At:      step.At,
	}
	action.Files = actionFiles(step)
	changes := stepChanges(step)
	summarizeChanges(&action, changes, step.OmittedChanges)
	if len(action.Changes) == 0 && action.ChangeKind == "" {
		action.ChangeKind = toolKind(step.Name)
	}
	return action
}

// Исполнитель может дослать подробности вызова или обновить результат.
// Сохраняем место первого показа. Без идентификатора каждый вызов самостоятелен.
// В живом окне вызов без результата остаётся «выполняется», а в сохранённой
// истории отсутствие подтверждения означает неизвестный результат.
func actions(steps []Step, live bool) []Action {
	rows := make([]Action, 0, len(steps))
	byID := make(map[string]int)
	ids := make([]string, 0, len(steps))
	resolved := make(map[string]bool)

	for _, step := range steps {
		switch step.Kind {
		case "tool":
			name, _ := step.Activity()
			if index, found := byID[step.ID]; found {
				updateTool(&rows[index], step)
				continue
			}
			if step.ID != "" {
				byID[step.ID] = len(rows)
			}
			rows = append(rows, newTool(name, step))
			ids = append(ids, step.ID)
		case "res":
			if index, found := byID[step.ID]; found {
				row := &rows[index]
				row.Status = resultStatus(step)
				if image := actionImage(step); image != "" {
					row.Image = image
				} else if imageTool(row.Title) {
					if inline := inlineImage(step.Text); inline != "" {
						row.Image = inline
					}
				}
				resolved[step.ID] = true
			}
		case "text":
			if step.ID != "" {
				rows = append(rows, Action{
					Anchor: step.ID,
					At:     step.At,
				})
				ids = append(ids, "")
			}
		case "note":
			if step.Truncated && step.Dropped > 0 {
				rows = append(rows, Action{Dropped: step.Dropped})
				ids = append(ids, "")
			} else if reason := step.commandPolicy(); reason != "" {
				rows = append(rows, Action{CommandPolicy: reason, At: step.At})
				ids = append(ids, "")
			}
		}
	}
	if live {
		for index := range rows {
			if ids[index] != "" && rows[index].Status == "" && !resolved[ids[index]] {
				rows[index].Status = "running"
			}
		}
	}
	return rows
}
