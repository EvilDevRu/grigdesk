package editor

import (
	"encoding/json"
	"strings"
	"testing"
)

// Чтение для чата работает независимо от плагина «Код». Для редактора
// запрос со списком путей ограничен видимой областью даже при ошибке QML.
func TestWorktreeRequests(t *testing.T) {
	q := sampleQuery("chat-worktrees")
	r, ok := q.prepare()
	if !ok || r.url(q.Project) != "/api/chat/workdir/atlas/worktrees" || r.method != "GET" {
		t.Fatal(r)
	}

	q.Kind = "chat-project-worktrees"
	q.Repos = []string{"mobile", "api"}
	r, ok = q.prepare()
	if !ok || r.method != "GET" || r.url(q.Project) != "/api/chat/workdir/atlas/worktrees" ||
		len(r.args) != 0 {
		t.Fatal(r)
	}
	for _, keys := range [][]string{nil, {"../bad"}, {"UPPER"}, make([]string, maxProjectRepos+1)} {
		bad := q
		bad.Repos = keys
		if _, ok := bad.prepare(); ok {
			t.Fatal("Недопустимый список репозиториев", len(keys))
		}
	}

	q.Kind = "worktrees"
	q.Refs = true
	q.Paths = []string{q.Root, "/demo/папка +#?"}
	r, ok = q.prepare()
	data, _ := json.Marshal(q.Paths)
	if !ok || r.args.Get("repo") != q.Repo || r.args.Get("refs") != "1" ||
		r.args.Get("paths") != string(data) || r.args.Has("root") {
		t.Fatal(r)
	}

	for _, paths := range [][]string{{"../new"}, {"/work/./main"}, make([]string, 7)} {
		q.Paths = paths
		if _, ok := q.prepare(); ok {
			t.Fatal("Недопустимый список", paths)
		}
	}
}

// Клиент передаёт только проверенные имена ссылок, папку и ожидаемый коммит.
// Пустая ветка означает повторное открытие и допустима только для локальной ссылки.
func TestWorktreeConfirmation(t *testing.T) {
	q := sampleQuery("worktree-add")
	q.Ref = "refs/remotes/origin/stable"
	q.Branch = "feat/поиск"
	q.Folder = q.Root + "-ещё одна"
	q.Version = strings.Repeat("a", 40)
	if _, ok := q.prepare(); ok {
		t.Fatal("Создание без подтверждения")
	}

	q.Confirmed = true
	r, ok := q.prepare()
	if !ok || r.method != "POST" || r.args.Get("root") != q.Root || r.payload["path"] != q.Folder ||
		r.payload["ref"] != q.Ref || r.payload["branch"] != q.Branch || r.payload["expectedCommit"] != q.Version {
		t.Fatal(r)
	}

	for _, branch := range []string{"", "HEAD", "-b", "a/.x", "a.lock/b", "a..b", "a@{1}"} {
		bad := q
		bad.Branch = branch
		if _, ok := bad.prepare(); ok {
			t.Fatalf("Некорректная ветка принята %+v", bad)
		}
	}

	for _, folder := range []string{"/elsewhere/folder", q.Root, q.Root + "/inner", "/demo/atlas/.git"} {
		bad := q
		bad.Folder = folder
		if _, ok := bad.prepare(); ok {
			t.Fatal("Некорректная папка принята", folder)
		}
	}

	q.Branch = ""
	q.Ref = "refs/heads/stable"
	if _, ok := q.prepare(); !ok {
		t.Fatal("Не разрешена свободная локальная ветка")
	}

	q.Kind = "worktree-remove"
	if _, ok := q.prepare(); ok {
		t.Fatal("Подтверждение удаления по коммиту вместо версии папки")
	}
	q.Version = hash(q.Folder)
	r, ok = q.prepare()
	if !ok || len(r.payload) != 2 || r.payload["expectedVersion"] != q.Version {
		t.Fatal(r)
	}
	q.Confirmed = false
	if _, ok := q.prepare(); ok {
		t.Fatal("Удаление без подтверждения")
	}
}

// Привязка чата не получает соседние репозитории и чужие служебные поля.
// Незнакомая причина запрета в новом сервере исключает удаление в старом клиенте.
func TestWorktreeFiltering(t *testing.T) {
	q := sampleQuery("chat-worktrees")
	raw := []byte(`{"worktrees":[
		{"repoKey":"mobile","path":"/repo/copy","branch":"feat","token":"private"},
		{"repoKey":"api","path":"/repo/other"},
		{"repoKey":"mobile","path":"../wrong"}
	]}`)
	reply := decode(q, raw)
	body, _ := json.Marshal(reply)
	if reply.Error != "" || strings.Contains(string(body), "private") || len(reply.Data.([]tree)) != 1 ||
		reply.Data.([]tree)[0].Path != "/repo/copy" {
		t.Fatal(string(body))
	}

	q.Kind = "worktrees"
	result := treeList{
		Branches: []branch{},
		Trees: []treeInfo{
			{tree: tree{Path: q.Root, Main: true}, Version: hash("main")},
			{tree: tree{Path: "/demo/other"}, Version: hash("other"), Blocked: "future"},
			{tree: tree{Path: "/demo/dirty"}, Version: hash("dirty"), Changes: 1},
		},
	}

	rows := demoReply(q, result).Data.(treeList).Trees
	if rows[1].Blocked != "treeUnavailable" || rows[0].Version+rows[1].Version+rows[2].Version != "" {
		t.Fatal(rows)
	}
	result.Trees[1].Path = q.Root
	if demoReply(q, result).Error == "" {
		t.Fatal("Совпадающие копии")
	}
}

// Путь в паспорте может быть ссылкой на дополнительную копию. У старого
// сервера без метки всё ещё можно найти регистрацию по точному пути.
func TestWorktreeRegistration(t *testing.T) {
	reply := decode(sampleQuery("repos"), []byte(`{"repos":[
		{"key":"alias","dir":"/work/link","trees":[
			{"path":"/work/main","main":true},{"path":"/work/other","registered":true}
		]},
		{"key":"old","dir":"/work/main","trees":[{"path":"/work/main","main":true}]}
	]}`))
	repos, ok := reply.Data.([]repository)
	if !ok || repos[0].Trees[0].Registered || !repos[0].Trees[1].Registered || !repos[1].Trees[0].Registered {
		t.Fatal(reply)
	}
}

// Общий каталог проекта отдаёт копии всех репозиториев и не пропускает
// служебные поля, чужие ключи и недопустимые пути. Повтор строки остаётся один.
func TestWorktreeProjectCatalog(t *testing.T) {
	q := sampleQuery("chat-project-worktrees")
	q.Repos = []string{"mobile", "api"}
	raw := []byte(`{"worktrees":[
		{"repoKey":"api","path":"/repo/api-fix","branch":"fix","token":"private","extra":1},
		{"repoKey":"mobile","path":"/repo/../bad","branch":"wrong"},
		{"repoKey":"other","path":"/repo/other","branch":"hidden"},
		{"repoKey":"api","path":"/repo/api-fix","branch":"fix"},
		{"repoKey":"api","path":"/repo/api-release","branch":"bad\nline"}
	]}`)
	reply := decode(q, raw)
	body, _ := json.Marshal(reply)
	rows, ok := reply.Data.([]projectTree)
	if reply.Error != "" || !ok || len(rows) != 2 || strings.Contains(string(body), "private") ||
		strings.Contains(string(body), "hidden") || rows[0].RepoKey != "api" ||
		rows[0].Name != "api-fix" || rows[1].Path != "/repo/api-release" || rows[1].Branch != "" {
		t.Fatal(string(body))
	}

	q.Repos = []string{"../bad"}
	if decode(q, raw).Error == "" {
		t.Fatal("Разрешён недопустимый ключ")
	}
	q.Repos = nil
	if decode(q, raw).Error == "" {
		t.Fatal("Разрешён пустой список репозиториев")
	}
}

// Демо отдаёт общий список копий проекта с ключами репозиториев. Сначала
// создаём копию в одном из репозиториев, затем читаем каталог проекта.
func TestDemoProjectCatalog(t *testing.T) {
	store := memory{}
	q := sampleQuery("chat-project-worktrees")
	q.Repos = []string{"mobile", "api"}
	q.Repo = ""
	if rows := store.respond(q).Data.([]projectTree); len(rows) != 0 {
		t.Fatal(rows)
	}

	list := sampleQuery("worktrees")
	list.Repo = "api"
	list.Root = "/demo/atlas/api"
	list.Refs = true
	tip := store.respond(list).Data.(treeList).Branches[0]
	add := sampleQuery("worktree-add")
	add.Repo = "api"
	add.Root = "/demo/atlas/api"
	add.Branch = "feat/demo-catalog"
	add.Folder = add.Root + "-demo-catalog"
	add.Ref = tip.Ref
	add.Version = tip.Commit
	add.Confirmed = true
	if reply := store.respond(add); reply.Error != "" {
		t.Fatal(reply)
	}

	rows := store.respond(q).Data.([]projectTree)
	if len(rows) != 1 || rows[0].RepoKey != "api" || rows[0].Path != add.Folder ||
		rows[0].Branch != "feat/demo-catalog" {
		t.Fatal(rows)
	}
}

// Виртуальная копия получает чистый HEAD. Сохранение файла не меняет исходник,
// а версия удалённого каталога не подходит после открытия той же ветки заново.
func TestDemoWorktreeLifecycle(t *testing.T) {
	store := memory{}
	list := sampleQuery("worktrees")
	list.Refs = true
	tip := store.respond(list).Data.(treeList).Branches[0]
	add := sampleQuery("worktree-add")
	add.Ref = tip.Ref
	add.Version = tip.Commit
	add.Branch = "feat/demo"
	add.Confirmed = true
	add.Folder = "/demo/atlas/api"
	if reply := store.respond(add); reply.Error != "treeFolderError" {
		t.Fatal(reply)
	}

	add.Folder = add.Root + "-demo"
	if reply := store.respond(add); reply.Error != "" {
		t.Fatal(reply)
	}
	row := store.respond(list).Data.(treeList).Trees[1]
	if row.Changes != 0 || !digest.MatchString(row.Version) {
		t.Fatal(row)
	}

	remove := sampleQuery("worktree-remove")
	remove.Root = row.Path
	remove.Version = row.Version
	remove.Confirmed = true
	if reply := store.respond(remove); reply.Error != "" {
		t.Fatal(reply)
	}

	add.Branch = ""
	add.Ref = "refs/heads/feat/demo"
	if reply := store.respond(add); reply.Error != "" {
		t.Fatal(reply)
	}
	if reply := store.respond(remove); reply.Error != "treeStale" {
		t.Fatal(reply)
	}

	file := sampleQuery("file")
	origin := store.respond(file).Data.(document)
	file.Root = row.Path
	copy := store.respond(file).Data.(document)
	if origin.Content == copy.Content {
		t.Fatal("В копию попали незакоммиченные правки")
	}

	content := "Текст в другой копии"
	file.Kind = "save"
	file.Version = copy.Version
	file.Content = &content
	if reply := store.respond(file); reply.Error != "" {
		t.Fatal(reply)
	}
	if reply := store.respond(remove); reply.Error != "treeDirty" {
		t.Fatal(reply)
	}
	if store.respond(sampleQuery("file")).Data.(document) != origin {
		t.Fatal("Исходник изменился")
	}
}
