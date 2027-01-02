package editor

import (
	"crypto/sha256"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"maps"
	"path"
	"regexp"
	"slices"
	"sort"
	"strings"
	"sync"

	"grigdesk.local/tools/client/core/catalog"
	"grigdesk.local/tools/client/core/internal/linechanges"
)

//go:embed demo.json
var sample []byte

type memory struct {
	sync.Mutex
	roots    map[string]*checkout
	copies   map[string][]tree
	branches map[string]map[string]*checkout
	next     int
}

var example memory

type files = map[string]string

type checkout struct {
	branch     string
	identity   int
	head       files
	staged     files
	work       files
	log        []commit
	history    map[string]files
	localRules map[string]bool
	backup     *demoBackup
}

func hash(text string) string {
	value := sha256.Sum256([]byte(text))
	return hex.EncodeToString(value[:])
}

// Три независимых состояния нужны для случая, когда один и тот же файл
// частично подготовлен и имеет более позднюю рабочую редакцию.
func createCheckout() *checkout {
	var work files
	if json.Unmarshal(sample, &work) != nil {
		return nil
	}
	staged := maps.Clone(work)
	const discount = "app/Pricing/Discount.php"
	staged[discount] = strings.Replace(staged[discount], "< self::LIMIT", "<= self::LIMIT", 1)
	head := maps.Clone(staged)
	delete(head, "tests/Unit/DiscountTest.php")
	return &checkout{
		branch:     "feature/discount",
		work:       work,
		staged:     staged,
		head:       head,
		log:        []commit{{Hash: "b23af85", Subject: "Atlas", Base: "0000000"}},
		history:    map[string]files{"b23af85": maps.Clone(head), "0000000": {}},
		localRules: map[string]bool{},
	}
}

// Имена в демо не обозначают каталоги хоста. Одна копия в памяти
// обслуживает только выбранную пару из общего автономного каталога.
func (m *memory) respond(q Query) Reply {
	m.Lock()
	defer m.Unlock()
	repos := []repository{}
	var selected []tree
	projectTrees := []projectTree{}
	for _, project := range catalog.Sample().Projects {
		for _, repo := range project.Repos {
			id := repo.DemoDir
			if id == "" {
				id = "/demo/" + project.ID + "/" + repo.Key
			}
			if q.Kind == "worktree-add" && id == q.Folder {
				return Reply{Error: "treeFolderError"}
			}
			if project.ID != q.Project {
				continue
			}

			root := tree{
				Path:       id,
				Branch:     "feature/discount",
				Name:       repo.Key,
				Main:       true,
				Registered: true,
			}
			rows := append([]tree{root}, m.copies[id]...)
			for _, row := range rows[1:] {
				projectTrees = append(projectTrees, projectTree{
					RepoKey: repo.Key,
					Path:    row.Path,
					Branch:  row.Branch,
					Name:    row.Name,
				})
			}
			repos = append(repos, repository{Key: repo.Key, Dir: id, Trees: rows})
			if repo.Key == q.Repo {
				selected = rows
			}
		}
	}
	if len(repos) == 0 {
		return invalid()
	}
	if q.Kind == "repos" {
		return demoReply(q, object{"repos": repos})
	}
	if q.Kind == "chat-project-worktrees" {
		return demoReply(q, object{"worktrees": projectTrees})
	}
	if len(selected) == 0 {
		return invalid()
	}
	if m.roots == nil {
		m.roots = map[string]*checkout{}
		m.copies = map[string][]tree{}
		m.branches = map[string]map[string]*checkout{}
	}
	main := selected[0].Path
	if m.roots[main] == nil {
		m.roots[main] = createCheckout()
		m.branches[main] = map[string]*checkout{selected[0].Branch: m.roots[main]}
	}

	switch q.Kind {
	case "worktrees", "chat-worktrees", "worktree-add", "worktree-remove":
		return m.worktrees(q, selected)
	}

	for _, row := range selected {
		if row.Path == q.Root {
			return m.roots[q.Root].execute(q)
		}
	}

	return invalid()
}

func demoReply(q Query, data any) Reply {
	body, _ := json.Marshal(data)
	return decode(q, body)
}

// Список содержит только непосредственных детей. Виртуальный путь файла
// нельзя создать на месте каталога или за пределами существующего дерева.
func (c *checkout) list(dir string) []entry {
	seen := map[string]bool{}
	rows := []entry{}
	for file := range c.work {
		if dir != "" {
			if !strings.HasPrefix(file, dir+"/") {
				continue
			}
			file = strings.TrimPrefix(file, dir+"/")
		}
		first, _, folder := strings.Cut(file, "/")
		if !seen[first] {
			rows = append(rows, entry{Name: first, Dir: folder})
			seen[first] = true
		}
	}
	sort.Slice(rows, func(i, j int) bool {
		if rows[i].Dir != rows[j].Dir {
			return rows[i].Dir
		}
		return rows[i].Name < rows[j].Name
	})
	return rows
}

// Поиск и палитра используют одинаковый набор файлов, включая созданные
// в текущем сеансе. Номера строк начинаются с единицы.
func (c *checkout) search(q Query) Reply {
	names := []string{}
	data := results{Files: []hit{}, Matches: []hit{}}
	needle := q.Search
	if !q.Case {
		needle = strings.ToLower(needle)
	}
	var whole *regexp.Regexp
	if q.Word {
		boundary := `[^\pL\pN_]`
		whole = regexp.MustCompile("(^|" + boundary + ")" + regexp.QuoteMeta(needle) + "($|" + boundary + ")")
	}
	for _, name := range slices.Sorted(maps.Keys(c.work)) {
		if strings.Contains(strings.ToLower(name), strings.ToLower(q.Search)) {
			names = append(names, name)
			data.Files = append(data.Files, hit{Path: name})
		}
		if q.Kind == "quick-open" {
			continue
		}
		for i, s := range strings.Split(c.work[name], "\n") {
			text := s
			if !q.Case {
				text = strings.ToLower(s)
			}
			if strings.Contains(text, needle) && (whole == nil || whole.MatchString(text)) {
				if len(data.Matches) >= 200 {
					data.Truncated = true
					break
				}
				data.Matches = append(data.Matches, hit{Path: name, Line: i + 1, Text: s})
			}
		}
	}
	if q.Kind == "quick-open" {
		return demoReply(q, object{"files": names})
	}
	return demoReply(q, data)
}

// Адаптер проверяет версию и возвращает ту же квитанцию, что и сервер.
// Из демо нет обращений к файловой системе, агентам или Git.
func (c *checkout) execute(q Query) Reply {
	value, exists := c.work[q.Path]
	switch q.Kind {
	case "ls":
		return demoReply(q, object{"entries": c.list(q.Path)})
	case "quick-open", "search":
		return c.search(q)
	case "file":
		if !exists {
			return Reply{Error: "expired"}
		}
		return demoReply(q, object{
			"content": value, "size": len(value), "binary": false, "tooBig": false,
			"version": hash(value), "unchanged": q.Version == hash(value),
		})
	case "create", "save":
		if q.Kind == "create" {
			if exists || len(c.list(q.Path)) > 0 {
				return Reply{Error: "editorChanged"}
			}
			if dir := path.Dir(q.Path); dir != "." && len(c.list(dir)) == 0 {
				return Reply{Error: "expired"}
			}
		} else if !exists || hash(value) != q.Version {
			return Reply{Error: "editorChanged"}
		}
		c.work[q.Path] = *q.Content
		return demoReply(q, receipt{OK: true, Version: hash(*q.Content)})
	}
	return c.git(q)
}

// Для примера нужны только добавленные и изменённые файлы. Состояние
// вычисляется при каждом чтении, а не берётся из постоянного списка.
func changes(from, to files) []change {
	rows := []change{}
	for _, name := range slices.Sorted(maps.Keys(to)) {
		old, found := from[name]
		if found && old == to[name] {
			continue
		}
		state := "M"
		if !found {
			state = "A"
		}
		row := change{Path: name, Status: state}
		for _, piece := range linechanges.Blocks(old, to[name]) {
			row.Add += piece.NewCount
			row.Del += piece.OldCount
		}
		rows = append(rows, row)
	}
	return rows
}

// Версия охватывает вершину ветки и подготовленное содержимое.
// Отдельные изменения в рабочей папке не отменяют подтверждение.
func (c *checkout) indexVersion() string {
	data, _ := json.Marshal(c.staged)
	return hash(c.log[0].Hash + string(data))
}

// Коммит и подготовка меняют только три карты текущего проекта.
// Команды сети и платные запросы явно недоступны в демо.
func (c *checkout) git(q Query) Reply {
	switch q.Kind {
	case "git":
		return demoReply(q, status{
			IndexVersion: c.indexVersion(),
			Branch:       c.branch,
			Files:        c.workChanges(),
			Recovery:     c.recoveryInfo(),
			Staged:       changes(c.head, c.staged),
			Log:          c.log, HeadMessage: c.log[0].Subject,
		})
	case "action-preview", "action-execute", "action-restore", "ignore-preview", "ignore", "patch":
		return c.selection(q)
	case "file-diff", "partial-diff", "partial-index":
		before, after := c.staged[q.Path], c.work[q.Path]
		if q.Group == "staged" {
			before, after = c.head[q.Path], c.staged[q.Path]
		} else if q.Group == "commits" {
			before, after = c.history[q.Base][q.Path], c.history[q.To][q.Path]
		}
		if q.Kind != "file-diff" {
			return c.partial(q, before, after)
		}
		return demoReply(q, delta{
			Path: q.Path, Old: &before, New: &after, Fingerprint: hash(before + "\x00" + after),
		})
	case "branches":
		current := branch{Name: c.branch, Kind: "local", Current: true, Commit: c.log[0].Hash}
		return demoReply(q, object{"branches": []branch{current}})
	case "branch-diff":
		return demoReply(q, object{
			"range": object{"base": "0000000", "to": c.log[0].Hash},
			"files": changes(c.history["0000000"], c.head),
		})
	case "commit-search":
		rows := []commit{}
		for _, item := range c.log {
			if strings.Contains(strings.ToLower(item.Hash+" "+item.Subject), strings.ToLower(q.Search)) {
				rows = append(rows, item)
			}
		}
		return demoReply(q, object{"log": rows})
	case "commits-diff":
		for _, item := range c.log {
			if item.Hash == q.To {
				return demoReply(q, object{
					"range": object{"base": item.Base, "to": q.To},
					"files": changes(c.history[item.Base], c.history[q.To]),
				})
			}
		}
		return invalid()
	case "file-log":
		rows := []commit{}
		for _, item := range c.log {
			if c.history[item.Hash][q.Path] != c.history[item.Base][q.Path] {
				item.Path = q.Path
				rows = append(rows, item)
			}
		}
		return demoReply(q, object{"entries": rows})
	case "blame":
		rows := []commit{}
		for i := range strings.Split(c.work[q.Path], "\n") {
			rows = append(rows, commit{Hash: c.log[0].Hash, Author: "Atlas", Line: i + 1})
		}
		return demoReply(q, object{"lines": rows})
	case "stage":
		if value, ok := c.work[q.Path]; ok {
			c.staged[q.Path] = value
		} else {
			return invalid()
		}
	case "unstage":
		if text, found := c.head[q.Path]; found {
			c.staged[q.Path] = text
		} else {
			delete(c.staged, q.Path)
		}
	case "commit":
		if q.Version != "" && q.Version != c.indexVersion() {
			return Reply{Error: "editorIndexChanged"}
		}
		if !q.Amend && len(changes(c.head, c.staged)) == 0 {
			return Reply{Error: "editorGitFailed"}
		}
		parent := c.log[0].Hash
		id := hash(parent + q.Message)[:9]
		if q.Amend {
			parent = c.log[0].Base
			c.log = c.log[1:]
		}
		c.head = maps.Clone(c.staged)
		c.history[id] = c.head
		row := commit{Hash: id, Base: parent, Subject: strings.Split(q.Message, "\n")[0]}
		c.log = append([]commit{row}, c.log...)
		return demoReply(q, receipt{OK: true, Hash: id})
	default:
		return Reply{Error: "unavailable"}
	}
	return demoReply(q, receipt{OK: true})
}
