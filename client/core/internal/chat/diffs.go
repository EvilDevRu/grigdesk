package chat

import (
	"encoding/json"
	"io/fs"
	"strings"
	"unicode"

	"grigdesk.local/tools/client/core/internal/linechanges"
)

const (
	maxChanges     = 20
	maxDiffText    = 512 << 10
	maxChangePath  = 2048
	maxActionFiles = 20
)

// Change — публичное описание правки одного файла. Строки уже разобраны
// в нейтральные строки, поэтому QML не видит заголовки patch и сырые аргументы.
type Change struct {
	Path      string            `json:"path"`
	Kind      string            `json:"kind"`
	Rows      []linechanges.Row `json:"rows,omitempty"`
	Added     int               `json:"added"`
	Removed   int               `json:"removed"`
	Truncated bool              `json:"truncated,omitempty"`
}

// cleanActionPath оставляет только пригодный для показа путь источника.
// Служебные каталоги и управляющие символы не попадают в окно.
func cleanActionPath(value string) string {
	value = strings.TrimSpace(strings.TrimPrefix(value, "./"))
	if value == "" || len(value) > maxChangePath || strings.IndexFunc(value, unicode.IsControl) >= 0 {
		return ""
	}
	name := strings.TrimPrefix(value, "/")
	clean := fs.ValidPath(name)
	if !clean || name == "." || strings.Contains(value, "\\") ||
		strings.Contains("/"+name+"/", "/.git/") || strings.Contains("/"+name+"/", "/.state/") {
		return ""
	}
	return value
}

// normalizeKind приводит вид правки к единому набору для подписи и показа.
func normalizeKind(value, oldText, newText string) string {
	switch strings.ToLower(strings.TrimSpace(value)) {
	case "add", "create", "created", "new":
		return "add"
	case "delete", "remove", "removed", "deleted":
		return "delete"
	case "update", "edit", "changed", "modify":
		return "update"
	}
	if oldText == "" && newText != "" {
		return "add"
	}
	if oldText != "" && newText == "" {
		return "delete"
	}
	return "update"
}

// toolKind задаёт вид правки по инструменту, когда сервер не прислал changes.
func toolKind(name string) string {
	switch name {
	case "Write", "write":
		return "add"
	case "Edit", "NotebookEdit", "edit":
		return "update"
	}
	return ""
}

// boundedDiff ограничивает текст патча до разбора, сохраняя маркер сокращения
// как признак неполного содержимого.
func boundedDiff(value string) (string, bool) {
	if len(value) <= maxDiffText {
		return value, strings.Contains(value, "… сокращено …")
	}
	return value[:maxDiffText] + "\n… сокращено …\n", true
}

// parseDiffObject читает пару old/new старого формата и строит общие строки.
func parseDiffObject(raw json.RawMessage, kind string) (Change, bool) {
	var pair struct {
		Old string `json:"old"`
		New string `json:"new"`
	}
	if json.Unmarshal(raw, &pair) != nil {
		return Change{}, false
	}
	if pair.Old == "" && pair.New == "" {
		return Change{}, false
	}
	oldText, oldCut := boundedDiff(pair.Old)
	newText, newCut := boundedDiff(pair.New)
	rows, added, removed := linechanges.Rows(oldText, newText)
	return Change{
		Kind:      normalizeKind(kind, pair.Old, pair.New),
		Rows:      rows,
		Added:     added,
		Removed:   removed,
		Truncated: oldCut || newCut,
	}, true
}

// parseDiffRaw разбирает diff из changes: строку unified patch или пару old/new.
func parseDiffRaw(raw json.RawMessage, kind string) (Change, bool) {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || trimmed == "null" {
		return Change{}, false
	}
	if strings.HasPrefix(trimmed, `"`) {
		var patch string
		if json.Unmarshal(raw, &patch) != nil || patch == "" {
			return Change{}, false
		}
		patch, cut := boundedDiff(patch)
		rows, added, removed, truncated := linechanges.Unified(patch, kind)
		if len(rows) == 0 && added == 0 && removed == 0 && !truncated {
			return Change{}, false
		}
		return Change{
			Kind:      normalizeKind(kind, "", ""),
			Rows:      rows,
			Added:     added,
			Removed:   removed,
			Truncated: truncated || cut,
		}, true
	}
	if strings.HasPrefix(trimmed, "{") {
		return parseDiffObject(raw, kind)
	}
	return Change{}, false
}

// stepChanges собирает правки вызова. Поддерживаются новый массив changes,
// старый diff old/new и одиночная правка без пути.
func stepChanges(step Step) []Change {
	var items []struct {
		Path string          `json:"path"`
		Kind string          `json:"kind"`
		Diff json.RawMessage `json:"diff"`
	}
	var changes []Change
	if len(step.Changes) > 0 && json.Unmarshal(step.Changes, &items) == nil {
		for _, item := range items {
			change, ok := parseDiffRaw(item.Diff, item.Kind)
			if !ok {
				continue
			}
			change.Path = cleanActionPath(item.Path)
			changes = append(changes, change)
			if len(changes) == maxChanges {
				break
			}
		}
	}
	if len(changes) > 0 {
		return changes
	}

	if len(step.Diff) > 0 {
		change, ok := parseDiffRaw(step.Diff, toolKind(step.Name))
		if ok {
			change.Path = firstActionPath(step)
			changes = append(changes, change)
		}
	}
	return changes
}

// firstActionPath выбирает путь правки из структурированного списка файлов
// или публичного sub вызова, не разбирая аргументы инструмента.
func firstActionPath(step Step) string {
	files := stepFilePaths(step)
	if len(files) > 0 {
		return files[0]
	}
	return cleanActionPath(step.Sub)
}

// stepFilePaths возвращает очищенные пути из структурированного files шага.
func stepFilePaths(step Step) []string {
	var files []string
	if len(step.Files) == 0 || json.Unmarshal(step.Files, &files) != nil {
		return nil
	}
	paths := make([]string, 0, min(len(files), maxActionFiles))
	seen := map[string]bool{}
	for _, file := range files {
		path := cleanActionPath(file)
		if path == "" || seen[path] {
			continue
		}
		paths = append(paths, path)
		seen[path] = true
		if len(paths) == maxActionFiles {
			break
		}
	}
	return paths
}

// actionFiles дополняет пути правки sub-полем редакторских инструментов,
// когда сервер не прислал массив files.
func actionFiles(step Step) []string {
	files := stepFilePaths(step)
	if len(files) > 0 || toolKind(step.Name) == "" {
		return files
	}
	if path := cleanActionPath(step.Sub); path != "" {
		return []string{path}
	}
	return files
}

// summarizeChanges переносит в строку действия сводку по файлам: количество
// добавлений и удалений, вид первой правки и признак сокращения.
func summarizeChanges(row *Action, changes []Change, omitted int) {
	if len(changes) == 0 {
		if omitted > 0 {
			row.OmittedChanges = omitted
		}
		return
	}
	added, removed := 0, 0
	truncated := omitted > 0
	kind := changes[0].Kind
	for _, change := range changes {
		added += change.Added
		removed += change.Removed
		truncated = truncated || change.Truncated
		if change.Kind != kind {
			kind = ""
		}
	}
	row.Changes = changes
	row.Added = added
	row.Removed = removed
	row.Truncated = truncated
	row.OmittedChanges = omitted
	row.ChangeKind = kind
}
