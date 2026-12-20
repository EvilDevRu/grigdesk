package editor

import (
	"encoding/json"
	"strings"
	"testing"
)

// Все проверки начинают с одного существующего файла демонстрационного проекта.
// Меняем только проверяемое поле, чтобы отказ не скрывал ошибку в другом параметре.
func sampleQuery(kind string) Query {
	return Query{
		Kind:    kind,
		Project: "atlas",
		Repo:    "mobile",
		Root:    "/demo/atlas/mobile",
		Path:    "app/Pricing/Discount.php",
	}
}

// Проверка области выполняется до выбора транспорта. Ни мусорное имя метода,
// ни пустой путь не должны приводить к запросу всей рабочей копии.
func TestRejectInvalid(t *testing.T) {
	q := sampleQuery("file")
	for _, field := range []string{
		"", "/abs", "./a", "../../a", "a/../b", "x//y", ".git/config", "p/.state/a", "x\x00", "a\\b",
	} {
		q.Path = field
		if _, ok := q.prepare(); ok {
			t.Errorf("Разрешён путь %q", field)
		}
	}
	q = sampleQuery("save")
	content := "test"
	q.Content = &content
	if _, ok := q.prepare(); ok {
		t.Fatal("Разрешено сохранение без версии")
	}
	q.Version = hash("read")
	if _, ok := q.prepare(); !ok {
		t.Fatal("Отклонена корректная версия")
	}
	for _, kind := range []string{
		"commit", "commit-message", "push", "pull", "exec", "../plugins", "discard", "clean",
	} {
		q = sampleQuery(kind)
		q.Message = "subject"
		if _, ok := q.prepare(); ok {
			t.Errorf("Незнакомая команда или не подтверждено действие %s", kind)
		}
	}
	for _, bad := range []Query{
		{Kind: "git", Project: "atlas"},
		{Kind: "repos", Project: "atlas/../x"},
		{Kind: "git", Project: "atlas", Root: "/demo/a", Repo: ""},
		{Kind: "stage", Project: "atlas", Root: "/demo/a", Repo: "mobile"},
		{Kind: "git", Project: "atlas", Root: "../demo", Repo: "mobile"},
		{Kind: "search", Project: "atlas", Root: "/demo/a", Repo: "mobile", Search: "x"},
	} {
		if _, ok := bad.prepare(); ok {
			t.Errorf("Не проверены параметры %+v", bad)
		}
	}
}

// Отсутствие версии у старого сервера не даёт разрешения на запись.
// Явное отсутствие документа и пустой текст различаются после JSON.
func TestDecodeFile(t *testing.T) {
	q := sampleQuery("file")
	data := decode(q, []byte(`{"size":0,"binary":false,"tooBig":false,"content":""}`))
	if data.Error != "" || data.Data.(document).Version != "" {
		t.Fatal(data)
	}
	for _, bad := range []string{
		`{"size":0,"binary":false,"tooBig":false}`,
		`{"size":2,"binary":false,"tooBig":false,"content":"e"}`,
		`{"size":0,"binary":false,"tooBig":false,"content":"","version":"wrong"}`,
		`{"unchanged":true}`,
	} {
		if decode(q, []byte(bad)).Error != "invalid" {
			t.Error(bad)
		}
	}
	content := strings.Repeat("x", maxFile+1)
	q.Content = &content
	if Handle(t.Context(), 0, q).Error != "editorTooLarge" {
		t.Fatal("Не проверен размер до транспорта")
	}
}

// Два окна читают одну версию. После сохранения первым окном второе
// видит отказ. Повторный запрос с известной версией не возвращает текст.
func TestDemoConcurrentEditor(t *testing.T) {
	var store memory
	q := sampleQuery("file")
	original := store.respond(q).Data.(document)
	q.Version = original.Version
	if !store.respond(q).Data.(document).Unchanged {
		t.Fatal("Повторно передан весь документ")
	}
	q.Kind = "save"
	responses := make(chan Reply, 2)
	for _, value := range []string{"first", "second"} {
		go func(query Query) {
			query.Content = &value
			responses <- store.respond(query)
		}(q)
	}
	first, second := <-responses, <-responses
	if (first.Error == "") == (second.Error == "") || first.Error+second.Error != "editorChanged" {
		t.Fatal(first, second)
	}
	q = sampleQuery("file")
	q.Root = "/demo/atlas/api"
	if store.respond(q).Error == "" {
		t.Error("Принята копия другого репозитория")
	}
	q.Repo = "api"
	if store.respond(q).Data.(document) != original {
		t.Fatal("Два репозитория делят текст")
	}
}

// До коммита изменяется только индекс. Сохраняем две независимые правки,
// переносим одну и проверяем отклонение повторного использования токена.
func TestPartialCommit(t *testing.T) {
	var store memory
	initial := store.respond(sampleQuery("git")).Data.(status)
	q := sampleQuery("file")
	source := store.respond(q).Data.(document)
	revised := "// test\n" + source.Content
	q.Kind = "save"
	q.Content = &revised
	q.Version = source.Version
	if store.respond(q).Error != "" {
		t.Fatal("Не удалось сохранить")
	}
	q = sampleQuery("partial-diff")
	q.Group = "work"
	preview := store.respond(q).Data.(partial)
	if len(preview.Hunks) != 2 {
		t.Fatal(preview)
	}
	q.Kind = "partial-index"
	q.Atoms = []string{preview.Hunks[0].Atoms[0].ID}
	q.Token = preview.Token
	if store.respond(q).Error != "" || store.respond(q).Error != "editorGitFailed" {
		t.Fatal("Не проверена версия индекса")
	}
	q = sampleQuery("file-diff")
	q.Group = "staged"
	staged := store.respond(q).Data.(delta)
	if !strings.HasPrefix(*staged.New, "// test\n") || !strings.Contains(*staged.New, "<= self::LIMIT") {
		t.Fatal("Затронута лишняя замена")
	}
	q = sampleQuery("commit")
	q.Message = "проверка"
	q.Confirmed = true
	q.Version = initial.IndexVersion
	if store.respond(q).Error != "editorIndexChanged" {
		t.Fatal("Устаревшее подтверждение разрешило коммит")
	}
	q.Version = store.respond(sampleQuery("git")).Data.(status).IndexVersion
	request, ok := q.prepare()
	if !ok || request.payload["expectedIndex"] != q.Version || q.Version == "" {
		t.Fatal("Версия не передана серверу")
	}
	id := store.respond(q).Data.(receipt).Hash
	q = sampleQuery("git")
	git := store.respond(q).Data.(status)
	if len(git.Files) != 1 || len(git.Staged) != 0 || git.Log[0].Hash != id {
		t.Fatal(git)
	}
	q = sampleQuery("commits-diff")
	q.To = id
	result, _ := json.Marshal(store.respond(q))
	if !strings.Contains(string(result), q.Path) {
		t.Fatal(string(result))
	}
}
