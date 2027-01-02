package editor

import (
	"strings"
	"testing"
)

// Все команды изменения требуют отдельного подтверждения, действующей
// версии и точного выбора. Удаление никогда не подменяет откат.
func TestSelectionRequest(t *testing.T) {
	q := sampleQuery("action-execute")
	q.Path = ""
	q.Action = "discard"
	q.Section = "work"
	q.Token = hash("preview")
	q.Paths = []string{"a", "src/b"}

	if _, ok := q.prepare(); ok {
		t.Fatal("Разрешён откат без подтверждения")
	}
	q.Confirmed = true
	if r, ok := q.prepare(); !ok || r.method != "POST" || r.payload["group"] != "work" ||
		r.payload["confirmed"] != true {
		t.Fatal("Нет точной команды отката")
	}
	for _, paths := range [][]string{nil, {"a", "a"}, {"../b"}, {".git/a"}} {
		bad := q
		bad.Paths = paths
		if _, ok := bad.prepare(); ok {
			t.Fatal(paths)
		}
	}

	q.Action = "clean-new"
	if _, ok := q.prepare(); ok {
		t.Fatal("Разрешено удаление отслеживаемого файла")
	}
	q.Section = "untracked"
	q.Directory = "src"
	if _, ok := q.prepare(); ok {
		t.Fatal("Два способа задать область")
	}
	q.Paths = nil
	q.Action = "delete-new-dir"
	if _, ok := q.prepare(); !ok {
		t.Fatal("Отклонена новая папка")
	}
	q.Kind = "action-restore"
	if _, ok := q.prepare(); ok {
		t.Fatal("Разрешено произвольное восстановление целой папки")
	}
}

// Не принимаем незапрошенные пути, обрезанный результат или отсутствие
// обратимого режима у старого сервера при предпросмотре удаления.
func TestSelectionResponse(t *testing.T) {
	q := sampleQuery("action-preview")
	q.Path = ""
	q.Paths = []string{"a"}
	q.Section = "work"
	preview := selectionPreview{
		Token:    hash("preview"),
		Section:  q.Section,
		Eligible: []change{{Path: "other"}},
		Excluded: []skipped{},
	}
	if demoReply(q, preview).Error != "invalid" {
		t.Fatal("Принят другой файл")
	}
	preview.Eligible[0].Path = "a"
	preview.Section = ""
	if demoReply(q, preview).Error != "editorActionsLegacy" {
		t.Fatal("Старая версия принята без проверки")
	}
	q.Kind = "action-execute"
	ok := true
	result := selectionResult{OK: &ok, Completed: []change{}, Failed: []skipped{}, Unattempted: []change{}}
	if demoReply(q, result).Error != "invalid" {
		t.Fatal("Успех без обработанных путей")
	}
	ok = false
	result.Failed = []skipped{{Path: "a", Reason: "failed"}}
	if demoReply(q, result).Error != "" {
		t.Fatal("Потерян отчёт об ошибке")
	}
}

// Сценарий использует те же запросы и разбор ответов, что и Qt.
// Файл проходит через обе группы, откат, восстановление и локальный ignore.
func TestSelectionDemo(t *testing.T) {
	var store memory
	q := sampleQuery("repos")
	store.respond(q)
	q.Path = "app/new.txt"
	q.Kind = "create"
	value := "new"
	q.Content = &value
	if reply := store.respond(q); reply.Error != "" {
		t.Fatal(reply)
	}
	q.Paths = []string{q.Path}
	q.Path = ""
	q.Section = "untracked"
	q.Kind = "patch"
	if patch := store.respond(q).Data.(patch); !strings.Contains(*patch.Patch, "+new") {
		t.Fatal("Нет новых строк")
	}

	for _, action := range []string{"stage", "unstage", "clean-new"} {
		q.Section = "untracked"
		if action == "unstage" {
			q.Section = "staged"
		}
		q.Action = action
		q.Kind = "action-preview"
		q.Token = store.respond(q).Data.(selectionPreview).Token
		q.Kind = "action-execute"
		q.Confirmed = true
		if response := store.respond(q); response.Error != "" {
			t.Fatal(response)
		}
	}
	q.Kind = "git"
	backup := store.respond(q).Data.(status).Recovery
	if backup == nil {
		t.Fatal("Нет резервной копии")
	}
	q.Kind = "action-restore"
	q.Token = backup.Token
	if store.respond(q).Error != "" || store.respond(q).Error != "editorSelectionChanged" {
		t.Fatal("Восстановление не одноразовое")
	}
	q.Target = "local"
	q.Kind = "ignore-preview"
	q.Token = store.respond(q).Data.(ignoreRules).Token
	q.Kind = "ignore"
	if store.respond(q).Error != "" {
		t.Fatal("Не принято локальное правило")
	}
	q.Kind = "git"
	if len(store.respond(q).Data.(status).Files) != 1 {
		t.Fatal("Игнорируемый файл остался в изменениях")
	}
}
