// Package editor связывает редактор Qt с файловыми и Git-маршрутами.
// Порт 0 всегда обращается к изолированному проекту в памяти.
package editor

import (
	"context"
	"encoding/json"
	"io/fs"
	"net/url"
	"path"
	"regexp"
	"strings"
	"time"
	"unicode/utf16"

	"grigdesk.local/tools/client/core/internal/linechanges"
	"grigdesk.local/tools/client/core/platform/transport"
)

const maxFile = 1500000

var projectID = regexp.MustCompile("^[a-z0-9][a-z0-9_-]{0,40}$")
var repoKey = regexp.MustCompile("^[a-z0-9][a-z0-9_-]{0,63}$")
var digest = regexp.MustCompile("^[a-f0-9]{64}$")
var commitID = regexp.MustCompile("^[a-f0-9]{4,64}$")

var failures = map[string]string{
	"editor_stale":         "editorChanged",
	"editor_index_changed": "editorIndexChanged",
	"editor_unavailable":   "editorDenied",
	"hidden_path":          "editorDenied",
	"no_file":              "editorMissing",
	"no_repo":              "editorNoRepo",
	"git_busy":             "editorBusy",
	"no_base":              "editorNoBase",
	"no_model":             "editorNoModel",
	"unsupported_speed":    "prefSpeedUnavailable",
	"no_upstream":          "editorUpstream",
	"no_remote":            "editorUpstream",
	"too_large":            "editorTooLarge",
	"stale_changes":        "editorSelectionChanged",
	"bad_paths":            "editorSelectionChanged",
	"bad_path":             "editorDenied",
	"protected_directory":  "editorProtectedFolder",
	"tracked_path":         "editorTrackedFolder",
	"recovery_limit":       "editorRecoveryLimit",
	"git_failed":           "editorGitFailed",
}

type Query struct {
	Kind      string
	Project   string
	Repo      string
	Root      string
	Path      string
	Paths     []string
	Group     string
	Section   string
	Action    string
	Target    string
	Directory string
	Version   string
	Content   *string
	Baseline  *string
	Search    string
	Case      bool
	Word      bool
	Base      string
	To        string
	Message   string
	Amend     bool
	Token     string
	Atoms     []string
	Confirmed bool
	Branch    string
	Ref       string
	Folder    string
	Refs      bool
	Repos     []string
}

type object = map[string]any

type request struct {
	endpoint string
	args     url.Values
	method   string
	payload  object
}

// Нельзя превратить компонент имени в маршрут или передать буквальный
// путь за пределами рабочей копии. Окончательная проверка остаётся на сервере.
func validPath(name string) bool {
	if !fs.ValidPath(name) || name == "." || strings.ContainsAny(name, "\\\x00") {
		return false
	}
	for part := range strings.SplitSeq(name, "/") {
		if part == ".git" || part == ".state" {
			return false
		}
	}
	return true
}

func (q Query) scope() bool {
	return q.Repo != "" && !strings.ContainsRune(q.Repo, 0) && path.IsAbs(q.Root) &&
		path.Clean(q.Root) == q.Root && !strings.ContainsRune(q.Root, 0)
}

// Запросы чтения получают фиксированные пути и имена параметров.
// Любой путь в дереве передаётся только в query или JSON.
func (q Query) prepare() (request, bool) {
	r := request{endpoint: q.Kind, method: "GET", args: url.Values{}}
	if !projectID.MatchString(q.Project) {
		return r, false
	}
	if q.Kind == "repos" {
		return r, true
	}
	if q.Kind == "worktrees" || q.Kind == "chat-worktrees" || q.Kind == "chat-project-worktrees" {
		return q.treeList(r)
	}
	if !q.scope() || q.Path != "" && !validPath(q.Path) {
		return r, false
	}
	r.args.Set("repo", q.Repo)
	r.args.Set("root", q.Root)
	switch q.Kind {
	case "ls":
		r.args.Set("dir", q.Path)
	case "git":
		r.args.Set("edit", "1")
	case "branches", "branch-diff":
	case "commits-diff":
		r.args.Set("from", q.To)
		r.args.Set("to", q.To)
		return r, commitID.MatchString(q.To)
	case "quick-open", "search", "commit-search":
		r.args.Set("q", q.Search)
		if q.Kind == "search" && !q.Case {
			r.args.Set("case", "0")
		}
		if q.Kind == "search" && q.Word {
			r.args.Set("word", "1")
		}
		length := len(utf16.Encode([]rune(q.Search)))
		return r, length >= 1 && length <= 200 && (q.Kind == "quick-open" || length >= 2) &&
			!strings.ContainsRune(q.Search, 0)
	case "file", "save", "create":
		return q.document(r)
	case "file-log", "blame", "conflict":
		r.args.Set("path", q.Path)
		return r, validPath(q.Path)
	case "file-diff", "partial-diff":
		r.args.Set("path", q.Path)
		r.args.Set("group", q.Group)
		if q.Group == "commits" && q.Kind == "file-diff" {
			r.args.Set("base", q.Base)
			r.args.Set("to", q.To)
			return r, validPath(q.Path) && commitID.MatchString(q.Base) && commitID.MatchString(q.To)
		}
		return r, validPath(q.Path) && (q.Group == "work" || q.Group == "staged")
	default:
		return q.action(r)
	}
	return r, true
}

// Изменение требует версии последнего чтения. Отдельная команда создания
// запрещает неявную замену файла при совпадении имён.
func (q Query) document(r request) (request, bool) {
	if !validPath(q.Path) || q.Version != "" && !digest.MatchString(q.Version) {
		return r, false
	}
	r.endpoint = "file"
	r.args.Set("path", q.Path)
	r.args.Set("edit", "1")
	if q.Kind == "file" {
		if q.Version != "" {
			r.args.Set("version", q.Version)
		}
		return r, true
	}
	if q.Content == nil || len(*q.Content) > maxFile || strings.ContainsRune(*q.Content, 0) {
		return r, false
	}
	r.method = "PUT"
	r.payload = object{"content": *q.Content}
	if q.Kind == "create" {
		r.payload["create"] = true
		return r, q.Version == ""
	}
	r.payload["version"] = q.Version
	return r, q.Version != ""
}

// У каждой пишущей команды свой состав полей. Пользовательское подтверждение
// требуется для публикации, смены содержимого на диске и создания коммита.
func (q Query) action(r request) (request, bool) {
	r.method = "POST"
	r.payload = object{}
	if (q.Kind == "commit" || q.Kind == "commit-message") && q.Version != "" {
		if !digest.MatchString(q.Version) {
			return r, false
		}
		r.payload["expectedIndex"] = q.Version
	}
	switch q.Kind {
	case "action-preview", "action-execute", "action-restore", "ignore-preview", "ignore", "patch":
		return q.selection(r)
	case "worktree-add", "worktree-remove":
		return q.treeAction(r)
	case "stage", "unstage":
		r.payload["paths"] = []string{q.Path}
		return r, validPath(q.Path)
	case "partial-index":
		r.payload = object{"group": q.Group, "path": q.Path, "token": q.Token, "atomIds": q.Atoms}
		return r, validPath(q.Path) && (q.Group == "work" || q.Group == "staged") &&
			q.Token != "" && len(q.Atoms) > 0
	case "commit":
		r.payload["message"] = q.Message
		r.payload["amend"] = q.Amend
		return r, q.Confirmed && strings.TrimSpace(q.Message) != ""
	case "push", "pull", "commit-message":
		return r, q.Confirmed
	case "fetch":
		return r, true
	}
	return r, false
}

// Сетевые действия Git и генерация сообщения коммита могут ждать
// ответа удалённой системы значительно дольше чтения файла.
func Timeout(q Query) time.Duration {
	switch q.Kind {
	case "fetch", "pull", "push", "commit-message", "commit", "worktree-add", "worktree-remove",
		"action-preview", "action-execute", "action-restore", "ignore-preview", "ignore", "patch":
		return 2 * time.Minute
	}
	return 20 * time.Second
}

// Идентификатор проекта уже проверен при выборе команды. Имя файла
// остаётся параметром запроса даже при наличии решётки или вопросительного знака.
func (r request) url(project string) string {
	if r.endpoint == "chat-worktrees" || r.endpoint == "chat-project-worktrees" {
		return "/api/chat/workdir/" + project + "/worktrees"
	}
	target := "/api/code/" + project + "/" + r.endpoint
	if len(r.args) != 0 {
		target += "?" + r.args.Encode()
	}
	return target
}

// Handle не повторяет запись при обрыве соединения. Проверка нового
// снимка выполняется отдельно, в том числе после занятого индекса.
func Handle(ctx context.Context, port int, q Query) Reply {
	if q.Content != nil && len(*q.Content) > maxFile || q.Baseline != nil && len(*q.Baseline) > maxFile {
		return Reply{Error: "editorTooLarge"}
	}
	if q.Kind == "compare" {
		if q.Baseline == nil || q.Content == nil || !validPath(q.Path) {
			return invalid()
		}
		return Reply{Data: delta{
			Path:   q.Path,
			Old:    q.Baseline,
			New:    q.Content,
			Blocks: linechanges.Blocks(*q.Baseline, *q.Content),
		}}
	}
	if q.Kind == "turn-files" {
		if len(q.Paths) == 0 || len(q.Paths) > 400 {
			return invalid()
		}
		source := Handle(ctx, port, Query{Kind: "repos", Project: q.Project})
		if source.Error != "" {
			return source
		}
		return Reply{Data: mapTurn(q, source.Data.([]repository))}
	}
	r, ok := q.prepare()
	if !ok {
		return Reply{Error: "invalid"}
	}
	if port == 0 {
		return example.respond(q)
	}
	var body []byte
	mime := ""
	if r.payload != nil {
		body, _ = json.Marshal(r.payload)
		mime = "application/json"
	}
	codes := failures
	if q.Kind == "chat-worktrees" || q.Kind == "chat-project-worktrees" ||
		strings.HasPrefix(q.Kind, "worktree") {
		codes = worktreeFailures
	}
	options := transport.Options{
		MIME:       mime,
		ErrorCodes: codes,
	}
	if q.Kind == "chat-project-worktrees" {
		options.MapServerErrors = true
	}
	raw, reason := transport.Exchange(ctx, port, r.method, r.url(q.Project), body, options)
	if reason != "" {
		if reason == "expired" && q.Kind == "worktrees" {
			reason = "treeUnsupported"
		} else if reason == "expired" && (q.Kind == "save" || q.Kind == "create") {
			reason = "editorChanged"
		} else if reason == "access" {
			reason = "editorDenied"
		} else if reason == "expired" && r.method == "POST" {
			reason = "editorGitFailed"
		}
		return Reply{Error: reason}
	}
	return decode(q, raw)
}
