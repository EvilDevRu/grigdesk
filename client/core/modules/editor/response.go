package editor

import (
	"encoding/json"
	"path"
	"strings"

	"grigdesk.local/tools/client/core/internal/linechanges"
)

type Reply struct {
	Data  any    `json:"data,omitempty"`
	Error string `json:"error,omitempty"`
}

type tree struct {
	Path       string `json:"path"`
	Name       string `json:"name"`
	Branch     string `json:"branch"`
	Main       bool   `json:"main"`
	Registered bool   `json:"registered"`
}

type repository struct {
	Key   string `json:"key"`
	Dir   string `json:"dir,omitempty"`
	Trees []tree `json:"trees"`
}

type entry struct {
	Name string `json:"name"`
	Dir  bool   `json:"dir"`
}

type change struct {
	Path      string `json:"path"`
	Status    string `json:"status"`
	OldPath   string `json:"oldPath,omitempty"`
	Add       int    `json:"add"`
	Del       int    `json:"del"`
	Binary    bool   `json:"binary"`
	Untracked *bool  `json:"untracked,omitempty"`
}

type commit struct {
	Hash    string `json:"hash"`
	Subject string `json:"subject"`
	When    string `json:"when"`
	Base    string `json:"base,omitempty"`
	Path    string `json:"path,omitempty"`
	Author  string `json:"author,omitempty"`
	Line    int    `json:"line,omitempty"`
}

type tracking struct {
	Detached bool   `json:"detached"`
	Upstream string `json:"upstream"`
	Ahead    int    `json:"ahead"`
	Behind   int    `json:"behind"`
}

type status struct {
	Recovery     *recovery `json:"recovery,omitempty"`
	IndexVersion string    `json:"indexVersion,omitempty"`
	Branch       string    `json:"branch"`
	Files        []change  `json:"files"`
	Staged       []change  `json:"staged"`
	Log          []commit  `json:"log"`
	Tracking     tracking  `json:"tracking"`
	HeadMessage  string    `json:"headMessage"`
}

type hit struct {
	Path string `json:"path"`
	Line int    `json:"line"`
	Text string `json:"text"`
}

type results struct {
	Files     []hit `json:"files"`
	Matches   []hit `json:"matches"`
	Truncated bool  `json:"truncated"`
}

type document struct {
	Content   string `json:"content"`
	Version   string `json:"version"`
	Unchanged bool   `json:"unchanged"`
	ReadOnly  bool   `json:"readOnly"`
}

type receipt struct {
	OK      bool   `json:"ok"`
	Version string `json:"version,omitempty"`
	Hash    string `json:"hash,omitempty"`
	Title   string `json:"title,omitempty"`
}

type branch struct {
	Ref      string `json:"ref,omitempty"`
	Name     string `json:"name"`
	Kind     string `json:"kind"`
	Commit   string `json:"commit"`
	Current  bool   `json:"current"`
	Occupied string `json:"occupied"`
}

type atom struct {
	ID      string `json:"id"`
	OldLine int    `json:"oldLine"`
	NewLine int    `json:"newLine"`
	OldText string `json:"oldText"`
	NewText string `json:"newText"`
}

type hunk struct {
	ID    string `json:"id"`
	Atoms []atom `json:"atoms"`
}

type partial struct {
	Path        string `json:"path"`
	Group       string `json:"group"`
	Token       string `json:"token"`
	Fingerprint string `json:"fingerprint"`
	Hunks       []hunk `json:"hunks"`
}

type delta struct {
	Blocks      []linechanges.Block `json:"blocks"`
	Path        string              `json:"path"`
	Fingerprint string              `json:"fingerprint"`
	Binary      bool                `json:"binary"`
	TooBig      bool                `json:"tooBig"`
	Old         *string             `json:"oldContent"`
	New         *string             `json:"newContent"`
}

type side struct {
	Content  string `json:"content"`
	Binary   bool   `json:"binary"`
	TooBig   bool   `json:"tooBig"`
	Presence bool   `json:"presence"`
}

type conflict struct {
	Path   string `json:"path"`
	Ours   *side  `json:"ours"`
	Theirs *side  `json:"theirs"`
	Base   *side  `json:"base"`
	Work   *side  `json:"work"`
}

func invalid() Reply {
	return Reply{Error: "invalid"}
}

// Ответ старого сервера не содержит версии и остаётся доступным только
// для чтения. Пустое содержимое отличается от отсутствующего поля.
func decodeFile(q Query, raw []byte) Reply {
	var data struct {
		Content   *string
		Size      *int
		Version   string
		ReadOnly  bool
		Unchanged bool
		Binary    *bool
		TooBig    *bool
	}
	if json.Unmarshal(raw, &data) != nil || data.Version != "" && !digest.MatchString(data.Version) {
		return invalid()
	}
	if data.ReadOnly && data.Version != "" {
		return invalid()
	}
	if data.Unchanged {
		if data.Version == "" || data.Version != q.Version {
			return invalid()
		}
		return Reply{Data: document{Unchanged: true, Version: q.Version}}
	}
	if data.Binary == nil || data.TooBig == nil || data.Content == nil || data.Size == nil || *data.Size < 0 {
		return invalid()
	}
	if *data.TooBig || *data.Size > maxFile {
		return Reply{Error: "editorTooLarge"}
	}
	if *data.Binary || strings.ContainsRune(*data.Content, 0) {
		return Reply{Error: "editorBinary"}
	}
	if len(*data.Content) != *data.Size {
		return invalid()
	}
	return Reply{Data: document{
		Content: *data.Content, Version: data.Version, ReadOnly: data.ReadOnly,
	}}
}

// В карточке репозитория не нужны команды и исходные настройки плагина.
// Для файлового дерева принимаем только однокомпонентные имена.
func browse(q Query, raw []byte) Reply {
	switch q.Kind {
	case "repos":
		var data struct{ Repos []repository }
		if json.Unmarshal(raw, &data) != nil || data.Repos == nil {
			return invalid()
		}
		for _, repo := range data.Repos {
			if repo.Key == "" || repo.Trees == nil {
				return invalid()
			}
			for i, item := range repo.Trees {
				repo.Trees[i].Registered = item.Registered || item.Path == repo.Dir || repo.Dir == "" && item.Main
				if !path.IsAbs(item.Path) || path.Clean(item.Path) != item.Path {
					return invalid()
				}
			}
		}
		return Reply{Data: data.Repos}
	case "ls":
		var data struct{ Entries []entry }
		if json.Unmarshal(raw, &data) != nil || data.Entries == nil {
			return invalid()
		}
		entries := make([]entry, 0, len(data.Entries))
		for _, row := range data.Entries {
			if validPath(row.Name) && !strings.Contains(row.Name, "/") {
				entries = append(entries, row)
			}
		}
		return Reply{Data: entries}
	case "file":
		return decodeFile(q, raw)
	case "quick-open":
		var data struct{ Files []string }
		if json.Unmarshal(raw, &data) != nil || data.Files == nil {
			return invalid()
		}
		return Reply{Data: data.Files}
	case "search":
		var data results
		if json.Unmarshal(raw, &data) != nil || data.Files == nil || data.Matches == nil {
			return invalid()
		}
		return Reply{Data: data}
	}
	return invalid()
}

// История и сравнение относятся к конкретному пути и группе. Подмена
// результата или пропуск стороны не должны превращаться в пустой диф.
func comparison(q Query, raw []byte) Reply {
	switch q.Kind {
	case "file-diff":
		var result delta
		if json.Unmarshal(raw, &result) != nil || result.Path != q.Path || result.Old == nil || result.New == nil {
			return invalid()
		}
		if result.Binary {
			return Reply{Error: "editorBinary"}
		}
		if result.TooBig {
			return Reply{Error: "editorTooLarge"}
		}
		result.Blocks = linechanges.Blocks(*result.Old, *result.New)
		return Reply{Data: result}
	case "partial-diff":
		var result partial
		if json.Unmarshal(raw, &result) != nil || result.Path != q.Path || result.Group != q.Group ||
			result.Token == "" || result.Hunks == nil {
			return invalid()
		}
		return Reply{Data: result}
	case "conflict":
		var result conflict
		if json.Unmarshal(raw, &result) != nil || result.Path != q.Path {
			return invalid()
		}
		for _, part := range []*side{result.Base, result.Ours, result.Theirs, result.Work} {
			if part == nil || part.Binary || part.TooBig {
				return Reply{Error: "editorBinary"}
			}
		}
		return Reply{Data: result}
	case "commits-diff", "branch-diff":
		var result struct {
			Files []change `json:"files"`
			Range struct {
				Base string `json:"base"`
				To   string `json:"to"`
			} `json:"range"`
		}
		if json.Unmarshal(raw, &result) != nil || result.Files == nil || !commitID.MatchString(result.Range.Base) ||
			!commitID.MatchString(result.Range.To) {
			return invalid()
		}
		return Reply{Data: result}
	}
	return invalid()
}

// Данные для интерфейса всегда формируются из известных полей ответов.
// Для сохранения и Git-операций требуется положительная квитанция.
func decode(q Query, raw []byte) Reply {
	switch q.Kind {
	case "action-preview", "action-execute", "ignore-preview", "patch":
		return decodeSelection(q, raw)
	case "worktrees", "chat-worktrees", "chat-project-worktrees", "worktree-add":
		return decodeWorktrees(q, raw)
	case "repos", "ls", "file", "search", "quick-open":
		return browse(q, raw)
	case "file-diff", "partial-diff", "commits-diff", "branch-diff", "conflict":
		return comparison(q, raw)
	case "commit-search":
		var data struct{ Log []commit }
		if json.Unmarshal(raw, &data) != nil || data.Log == nil {
			return invalid()
		}
		return Reply{Data: data.Log}
	case "git":
		var result status
		if json.Unmarshal(raw, &result) != nil || result.Files == nil || result.Staged == nil || result.Log == nil {
			return invalid()
		}
		if result.IndexVersion != "" && !digest.MatchString(result.IndexVersion) {
			return invalid()
		}
		if backup := result.Recovery; backup != nil &&
			(!digest.MatchString(backup.Token) || !validPaths(backup.Paths)) {
			return invalid()
		}
		return Reply{Data: result}
	case "file-log", "blame":
		var data struct{ Entries, Lines []commit }
		if json.Unmarshal(raw, &data) != nil {
			return invalid()
		}
		rows := data.Entries
		if q.Kind == "blame" {
			rows = data.Lines
		}
		if rows == nil {
			return invalid()
		}
		return Reply{Data: rows}
	case "branches":
		var data struct{ Branches []branch }
		if json.Unmarshal(raw, &data) != nil || data.Branches == nil {
			return invalid()
		}
		return Reply{Data: data.Branches}
	default:
		var data receipt
		if json.Unmarshal(raw, &data) != nil || !data.OK ||
			(q.Kind == "save" || q.Kind == "create") && !digest.MatchString(data.Version) ||
			q.Kind == "commit-message" && data.Title == "" {
			return invalid()
		}
		return Reply{Data: data}
	}
}
