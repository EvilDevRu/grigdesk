package chat

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"grigdesk.local/tools/client/core/internal/directory"
)

// Старые записи содержат числовой номер задачи, новый формат допускает строку.
// Номер со слешем запрещён до запуска хода или операции с памятью.
func TestCheckTarget(t *testing.T) {
	for _, test := range []struct {
		task any
		want string
	}{
		{float64(100000000014), ""},
		{"100000000014", ""},
		{"9/other", "invalid"},
	} {
		head := Head{Options: Options{
			ModelRef: ModelRef{
				Provider: "test",
				Model:    "one",
			},
			TaskID: test.task,
		}}
		if got := head.CheckTarget(); got != test.want {
			t.Errorf("Адресат %T(%v): получено %q, ожидалось %q", test.task, test.task, got, test.want)
		}
	}
}

// Ограничение относится к размеру UTF-8. Вложения без подписи можно
// отправлять отдельно, но пустая строка без вложений не является сообщением.
func TestDraft(t *testing.T) {
	for _, test := range []struct {
		draft Draft
		want  bool
	}{
		{Draft{Text: " \n\t "}, false},
		{Draft{Files: []string{"a"}}, true},
		{Draft{Text: strings.Repeat("я", 128<<10)}, true},
		{Draft{Text: strings.Repeat("я", 128<<10) + "!"}, false},
		{Draft{Text: "ok", Files: make([]string, 8)}, true},
		{Draft{Text: "ok", Files: make([]string, 9)}, false},
	} {
		if test.draft.Valid() != test.want {
			t.Errorf("text=%d files=%d", len(test.draft.Text), len(test.draft.Files))
		}
	}
}

// При одинаковом имени модели у разных исполнителей проверяем только её права.
// Выбор скорости зависит одновременно от каталога исполнителя и самой модели.
func TestProviderOptions(t *testing.T) {
	first := directory.Provider{
		ID: "first", Available: true,
		Models: []directory.Model{{ID: "one", Speeds: []string{"fast"}}, {ID: "two", Hidden: true}},
		Modes:  []directory.Mode{{ID: "read"}, {ID: "unsafe", Explicit: true}, {ID: "ask"}},
		PermissionModesRequiringExplicitSelection: []string{"ask"},
	}
	first.ChatSpeed.Modes = []string{"standard", "fast", "unknown"}
	second := directory.Provider{ID: "second", Available: true, Models: []directory.Model{{ID: "one"}}}
	models := directory.AvailableModels([]directory.Provider{first, second})
	if len(models) != 2 || !slices.Equal(models[0].Speeds, []string{"standard", "fast"}) {
		t.Fatal(models)
	}
	o := Options{ModelRef: ModelRef{Provider: "first", Model: "one"}, Mode: "read", Speed: "fast"}
	if !o.SupportedBy(models) {
		t.Fatal(o)
	}
	o.ModelRef.Provider = "second"
	if o.SupportedBy(models) {
		t.Fatal("Права перенесены от другого исполнителя")
	}
	o.ModelRef.Provider = "first"
	for _, mode := range []string{"", "unsafe", "ask"} {
		o.Mode = mode
		if o.SupportedBy(models) {
			t.Fatal(o)
		}
	}
}

// История и строка активности показывают лишь разрешённые поля.
// Повторная проекция не должна затирать ссылки и шаги в исходной записи.
func TestPublicMessage(t *testing.T) {
	m := Message{
		Role: "assistant",
		Attachments: []Attachment{
			{
				Name: "a, b",
				File: "private",
			},
			{Name: "c"},
		},
		Steps: []Step{
			{
				Kind: "internal",
				Text: "private",
			},
			{
				Kind: "tool",
				Name: "go",
				Text: "private",
			},
		},
	}
	for range 24 {
		m.Steps = append(m.Steps, Step{Kind: "tool", Name: "tool"})
	}

	row := m.Public()
	data, err := json.Marshal(row)
	if err != nil || strings.Contains(string(data), "private") || m.Attachments[0].File != "private" {
		t.Fatal(row, err)
	}
	if !slices.Equal(row.Files, []string{"a, b", "c"}) || len(row.Actions) != 25 ||
		row.Actions[0].Title != "go" || row.Actions[24].Title != "tool" {
		t.Fatal(row)
	}
	if _, ok := m.Steps[0].Activity(); ok {
		t.Fatal("Внутренний шаг показан в окне")
	}
	if text, ok := m.Steps[1].Activity(); !ok || text != "go" {
		t.Fatal(text)
	}
	step := Step{Kind: "note", Text: "  " + strings.Repeat("я", 321)}
	if text, ok := step.Activity(); !ok || text != strings.Repeat("я", 320)+"…" {
		t.Fatal(text)
	}
}
