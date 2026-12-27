package editor

import (
	"encoding/json"
	"path"
	"strings"
	"unicode"
)

var worktreeFailures = map[string]string{
	"worktree_invalid":              "treeInvalid",
	"worktree_occupied":             "treeOccupied",
	"worktree_folder":               "treeFolderError",
	"worktree_stale":                "treeStale",
	"worktree_unchecked":            "treeChangesUnknown",
	"worktree_unavailable":          "treeUnavailable",
	"worktree_main":                 "treeMainProtected",
	"worktree_registered":           "treeRegistered",
	"worktree_stand":                "treeStandProtected",
	"worktree_registry":             "treeStandUnknown",
	"worktree_dirty":                "treeDirty",
	"worktree_ignored":              "treeIgnored",
	"worktree_busy":                 "treePending",
	"worktree_masked":               "treeMasked",
	"worktree_locked":               "treeLocked",
	"worktree_detached":             "treeDetached",
	"worktree_agent":                "treeAgent",
	"worktree_chat":                 "treeLinked",
	"git_busy":                      "editorBusy",
	"git_failed":                    "editorGitFailed",
	"bad_root":                      "treeStale",
	"workdir_worktrees_unavailable": "treeUnavailable",
	"workdir_unknown_project":       "treeStale",
	"no_repo":                       "editorNoRepo",
	"no_git":                        "treeUnavailable",
	"plugin_disabled":               "treeUnsupported",
	"session_required":              "editorDenied",
}

type treeInfo struct {
	tree
	Changes  int    `json:"changes"`
	Chats    int    `json:"chats"`
	Task     string `json:"task"`
	Pipeline bool   `json:"pipeline"`
	Blocked  string `json:"blocked"`
	Version  string `json:"version"`
}

type treeList struct {
	Trees    []treeInfo `json:"trees"`
	Branches []branch   `json:"branches"`
}

// Общий каталог проекта для чата содержит только безопасные поля копии.
// Ключ репозитория сверяется с паспортом, а имя вычисляется из пути.
type projectTree struct {
	RepoKey string `json:"repoKey"`
	Path    string `json:"path"`
	Branch  string `json:"branch"`
	Name    string `json:"name"`
}

const maxProjectRepos = 128

// Список репозиториев проекта приходит из каталога QML и не может быть
// произвольным: принимаем только короткие ключи и ограниченное их число.
func validProjectRepos(keys []string) bool {
	if len(keys) == 0 || len(keys) > maxProjectRepos {
		return false
	}
	for _, key := range keys {
		if !repoKey.MatchString(key) {
			return false
		}
	}
	return true
}

func validRoot(root string) bool {
	return path.IsAbs(root) && root != "/" && len(root) <= 4096 &&
		path.Clean(root) == root && strings.IndexFunc(root, unicode.IsControl) < 0
}

// Для чата каталог доступен отдельно от плагина «Код». В редакторе считаем
// изменения только для видимой части списка вместо обхода каждого индекса.
func (q Query) treeList(r request) (request, bool) {
	if q.Kind == "chat-project-worktrees" {
		return r, validProjectRepos(q.Repos)
	}
	if q.Repo == "" || strings.ContainsRune(q.Repo, 0) || len(q.Paths) > 6 {
		return r, false
	}
	if q.Kind == "chat-worktrees" {
		return r, true
	}

	r.args.Set("repo", q.Repo)
	if q.Refs {
		r.args.Set("refs", "1")
	}
	if len(q.Paths) > 0 {
		for _, name := range q.Paths {
			if !validRoot(name) {
				return r, false
			}
		}

		data, _ := json.Marshal(q.Paths)
		r.args.Set("paths", string(data))
	}

	return r, true
}

// Пропускаем только полные имена веток с корректными компонентами пути.
// Окончательно существование ссылки и допустимость новой ветки проверяет Git.
func validRef(ref string) bool {
	if !strings.HasPrefix(ref, "refs/heads/") && !strings.HasPrefix(ref, "refs/remotes/") {
		return false
	}
	if strings.Contains(ref, "..") || strings.Contains(ref, "@{") || strings.HasSuffix(ref, ".") ||
		strings.ContainsAny(ref, " ~^:?*[\\") || strings.IndexFunc(ref, unicode.IsControl) >= 0 {
		return false
	}

	for part := range strings.SplitSeq(ref, "/") {
		if part == "" || strings.HasPrefix(part, ".") || strings.HasSuffix(part, ".lock") {
			return false
		}
	}

	return true
}

func fullCommit(value string) bool {
	return (len(value) == 40 || len(value) == 64) && commitID.MatchString(value)
}

// Имя новой ветки передаём отдельно от ссылки на исходный коммит.
// Пустое имя открывает существующую локальную ветку. Версия удаления обязательна.
func (q Query) treeAction(r request) (request, bool) {
	if !q.Confirmed || !validRoot(q.Root) {
		return r, false
	}
	if q.Kind == "worktree-remove" {
		r.payload = object{
			"confirmed":       true,
			"expectedVersion": q.Version,
		}

		return r, digest.MatchString(q.Version)
	}

	if !validRoot(q.Folder) || path.Dir(q.Folder) != path.Dir(q.Root) ||
		q.Root == q.Folder || strings.HasPrefix(path.Base(q.Folder), ".") ||
		!validRef(q.Ref) || !fullCommit(q.Version) ||
		strings.HasPrefix(q.Branch, "-") || q.Branch == "HEAD" ||
		q.Branch == "" && !strings.HasPrefix(q.Ref, "refs/heads/") ||
		q.Branch != "" && !validRef("refs/heads/"+q.Branch) {
		return r, false
	}

	r.payload = object{
		"confirmed":      true,
		"expectedCommit": q.Version,
		"ref":            q.Ref,
		"path":           q.Folder,
		"branch":         q.Branch,
	}

	return r, true
}

// Разговор может выбрать только дополнительное дерево собственного репозитория.
// Основную регистрацию представляет отсутствие поля worktreePath в workdir.
func chatTrees(q Query, raw []byte) Reply {
	var data struct {
		Worktrees []struct {
			RepoKey string
			Branch  string
			Path    string
		}
	}

	if json.Unmarshal(raw, &data) != nil || data.Worktrees == nil {
		return invalid()
	}

	result := []tree{}
	for _, row := range data.Worktrees {
		if row.RepoKey == q.Repo && validRoot(row.Path) {
			result = append(result, tree{
				Branch: row.Branch,
				Path:   row.Path,
				Name:   path.Base(row.Path),
			})
		}
	}

	return Reply{Data: result}
}

// Каталог чата отдаёт копии всех репозиториев проекта одним чтением.
// Посторонние ключи, служебные поля и недопустимые пути не попадают в QML.
func chatProjectTrees(q Query, raw []byte) Reply {
	if !validProjectRepos(q.Repos) {
		return invalid()
	}
	var data struct {
		Worktrees []struct {
			RepoKey string
			Branch  string
			Path    string
		}
	}
	if json.Unmarshal(raw, &data) != nil || data.Worktrees == nil {
		return invalid()
	}

	allowed := map[string]bool{}
	for _, key := range q.Repos {
		allowed[key] = true
	}
	result := []projectTree{}
	seen := map[string]bool{}
	for _, row := range data.Worktrees {
		if !allowed[row.RepoKey] || !validRoot(row.Path) {
			continue
		}
		key := row.RepoKey + "\x00" + row.Path
		if seen[key] {
			continue
		}
		seen[key] = true
		branch := row.Branch
		if len(branch) > 1024 || strings.IndexFunc(branch, unicode.IsControl) >= 0 {
			branch = ""
		}
		result = append(result, projectTree{
			RepoKey: row.RepoKey,
			Path:    row.Path,
			Branch:  branch,
			Name:    path.Base(row.Path),
		})
	}

	return Reply{Data: result}
}

// Удаление никогда не становится доступным из-за неполного или нового ответа.
// Незнакомая причина запрета закрывает действие до следующего чтения списка.
func decodeWorktrees(q Query, raw []byte) Reply {
	if q.Kind == "chat-worktrees" {
		return chatTrees(q, raw)
	}
	if q.Kind == "chat-project-worktrees" {
		return chatProjectTrees(q, raw)
	}
	if q.Kind == "worktree-add" {
		var result struct {
			OK   bool
			Tree tree
		}

		name := q.Branch
		if name == "" {
			name = strings.TrimPrefix(q.Ref, "refs/heads/")
		}
		if json.Unmarshal(raw, &result) != nil || !result.OK || result.Tree.Main ||
			result.Tree.Path != q.Folder || result.Tree.Branch != name {
			return invalid()
		}

		return Reply{Data: result.Tree}
	}

	var data treeList
	if json.Unmarshal(raw, &data) != nil || len(data.Trees) == 0 || data.Branches == nil {
		return invalid()
	}

	seen := map[string]bool{}
	for i := range data.Trees {
		row := &data.Trees[i]
		if !validRoot(row.Path) || seen[row.Path] || row.Main != (i == 0) ||
			row.Chats < 0 || row.Changes < -1 || row.Version != "" && !digest.MatchString(row.Version) {
			return invalid()
		}

		seen[row.Path] = true
		if row.Blocked != "" {
			row.Version = ""
			row.Blocked = worktreeFailures["worktree_"+row.Blocked]
			if row.Blocked == "" {
				row.Blocked = "treeUnavailable"
			}
		}
		if row.Main || row.Registered || row.Chats > 0 || row.Task != "" || row.Changes != 0 {
			row.Version = ""
		}
	}
	for _, item := range data.Branches {
		if !validRef(item.Ref) || !fullCommit(item.Commit) || item.Name == "" ||
			(item.Kind != "local" && item.Kind != "remote") {
			return invalid()
		}
	}

	return Reply{Data: data}
}
