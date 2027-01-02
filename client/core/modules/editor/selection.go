package editor

import (
	"encoding/json"
	"slices"
	"strings"
)

const maxSelection = 10000

type recovery struct {
	Token string   `json:"token"`
	Paths []string `json:"paths"`
}

type skipped struct {
	Path   string `json:"path"`
	Reason string `json:"reason"`
}

type selectionPreview struct {
	Token    string    `json:"token"`
	Section  string    `json:"section"`
	Eligible []change  `json:"eligible"`
	Excluded []skipped `json:"excluded"`
}

type selectionResult struct {
	OK          *bool     `json:"ok"`
	Completed   []change  `json:"completed"`
	Failed      []skipped `json:"failed"`
	Unattempted []change  `json:"unattempted"`
}

type ignoreRules struct {
	Token  string   `json:"token"`
	Paths  []string `json:"paths"`
	Target string   `json:"target"`
	Rules  []string `json:"rules"`
}

type patch struct {
	Patch     *string `json:"patch"`
	Truncated *bool   `json:"truncated"`
}

// Пустой выбор никогда не превращается в запрос всей рабочей копии.
// Повтор имени означал бы, что счётчик перед подтверждением неверен.
func validPaths(paths []string) bool {
	if len(paths) == 0 || len(paths) > maxSelection {
		return false
	}

	seen := make(map[string]bool, len(paths))
	for _, name := range paths {
		if !validPath(name) || seen[name] {
			return false
		}
		seen[name] = true
	}

	return true
}

// Для обычной папки посылаем точный список, в том числе при фильтре.
// Только правило для каталога и удаление новой папки используют её имя.
func (q Query) selection(r request) (request, bool) {
	directory := q.Directory != ""
	if q.Path != "" || directory && (len(q.Paths) != 0 || !validPath(q.Directory)) ||
		!directory && !validPaths(q.Paths) {
		return r, false
	}
	if directory {
		r.payload["directory"] = q.Directory
	} else {
		r.payload["paths"] = q.Paths
	}

	if q.Kind == "action-execute" || q.Kind == "action-restore" || q.Kind == "ignore" {
		if !q.Confirmed || !digest.MatchString(q.Token) {
			return r, false
		}
		r.payload["token"] = q.Token
		r.payload["confirmed"] = true
	}

	switch q.Kind {
	case "action-restore":
		return r, !directory
	case "ignore-preview", "ignore":
		r.payload["target"] = q.Target
		return r, q.Section == "untracked" && (q.Target == "shared" || q.Target == "local") &&
			len(q.Paths) <= 500
	}

	group := "work"
	if q.Section == "staged" {
		group = "staged"
	}
	if !slices.Contains([]string{"work", "staged", "untracked", "conflicts"}, q.Section) {
		return r, false
	}
	r.payload["group"] = group
	if q.Kind == "patch" {
		return r, !directory
	}

	r.payload["section"] = q.Section
	r.payload["action"] = q.Action
	switch q.Action {
	case "stage":
		return r, !directory && group == "work"
	case "unstage":
		return r, !directory && group == "staged"
	case "discard":
		return r, !directory && q.Section == "work"
	case "clean-new":
		return r, !directory && q.Section == "untracked"
	case "delete-new-dir":
		return r, directory && q.Section == "untracked"
	}

	return r, false
}

// Проверяем, что ответ относится ко всему исходному набору без добавлений.
// Для удаления папки сервер сам перечисляет все её обычные файлы.
func (q Query) covers(entries []change, skipped []skipped, remaining []change) bool {
	seen := make(map[string]bool)
	for _, rows := range [][]change{entries, remaining} {
		for _, row := range rows {
			if !validPath(row.Path) || seen[row.Path] || row.OldPath != "" && !validPath(row.OldPath) {
				return false
			}
			seen[row.Path] = true
		}
	}
	for _, row := range skipped {
		if !validPath(row.Path) || seen[row.Path] || row.Reason == "" {
			return false
		}
		seen[row.Path] = true
	}

	if q.Directory != "" {
		for name := range seen {
			if !strings.HasPrefix(name, q.Directory+"/") {
				return false
			}
		}
		return len(seen) <= maxSelection
	}
	if len(seen) != len(q.Paths) {
		return false
	}
	for _, name := range q.Paths {
		if !seen[name] {
			return false
		}
	}

	return true
}

// Обработанные, отклонённые и оставшиеся пути нужны даже при частичном
// результате. Ответ без признака секции не гарантирует отмену удаления.
func decodeSelection(q Query, raw []byte) Reply {
	switch q.Kind {
	case "action-preview":
		var data selectionPreview
		if json.Unmarshal(raw, &data) != nil || !digest.MatchString(data.Token) ||
			data.Eligible == nil || data.Excluded == nil || !q.covers(data.Eligible, data.Excluded, nil) {
			return invalid()
		}
		if data.Section == "" {
			return Reply{Error: "editorActionsLegacy"}
		}
		if data.Section != q.Section {
			return invalid()
		}
		return Reply{Data: data}
	case "action-execute":
		var data selectionResult
		if json.Unmarshal(raw, &data) != nil || data.OK == nil || data.Completed == nil ||
			data.Failed == nil || data.Unattempted == nil ||
			*data.OK != (len(data.Failed) == 0 && len(data.Unattempted) == 0) ||
			!q.covers(data.Completed, data.Failed, data.Unattempted) {
			return invalid()
		}
		return Reply{Data: data}
	case "ignore-preview":
		var data ignoreRules
		expected := q.Paths
		if q.Directory != "" {
			expected = []string{q.Directory}
		}
		if json.Unmarshal(raw, &data) != nil || !digest.MatchString(data.Token) ||
			data.Target != q.Target || !slices.Equal(data.Paths, expected) ||
			len(data.Rules) != len(expected) {
			return invalid()
		}
		return Reply{Data: data}
	case "patch":
		var data patch
		if json.Unmarshal(raw, &data) != nil || data.Patch == nil || data.Truncated == nil {
			return invalid()
		}
		return Reply{Data: data}
	}

	return invalid()
}
