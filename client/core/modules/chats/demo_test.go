package chats

import (
	"testing"

	"grigdesk.local/tools/client/core/internal/chat"
)

// Вставка чата не меняет начало следующей порции. Демо оставляет курсор
// действительным, как сервер с сохранённой последовательностью ключей.
func TestDemoListAfterCreation(t *testing.T) {
	var store demoStore
	query := Query{Kind: "list"}
	query.Cursor = store.page(query).Cursor
	before := store.page(query).Rows.([]chat.Head)
	if query.Cursor == "" || len(before) == 0 {
		t.Fatal("Нет продолжения списка")
	}

	created := store.edit(Query{
		Kind:   "new",
		ChatID: "fresh",
		Options: chat.Options{
			ModelRef: chat.ModelRef{Provider: "Codex", Model: "GPT-5.3"},
			Mode:     "read",
		},
	})
	if created.Error != "" {
		t.Fatal(created.Error)
	}

	after := store.page(query).Rows.([]chat.Head)
	if len(after) != len(before) || after[0].ID != before[0].ID {
		t.Fatal("Вставка сдвинула начало следующей страницы")
	}
}

// Тест использует свой набор бесед. Отклонённая команда не должна создавать чат,
// менять его версию или переносить параметры исполнителя при смене папки.
func TestDemoCommands(t *testing.T) {
	var store demoStore
	create := Query{Kind: "new", ChatID: "example"}
	if page := store.edit(create); page.Error != "noModel" {
		t.Fatal(page)
	}
	options := chat.Options{ModelRef: chat.ModelRef{Provider: "Codex", Model: "GPT-5.3"}, Mode: "read"}
	create.Options = options
	first := store.edit(create)
	if first.Error != "" || first.Chat.Revision != 1 {
		t.Fatal(first)
	}
	workdir := chat.Workdir{Kind: "project", ProjectID: "atlas"}
	move := Query{Kind: "workspace", ChatID: create.ChatID, Revision: 1, Options: chat.Options{Workdir: workdir}}
	moved := store.edit(move)
	if moved.Error != "" || moved.Chat.ModelRef != options.ModelRef || moved.Chat.Workdir != workdir {
		t.Fatal(moved)
	}
	if page := store.edit(move); page.Error != "expired" {
		t.Fatal(page)
	}
	options.Speed = "fast"
	changed := store.edit(Query{Kind: "options", ChatID: create.ChatID, Revision: 2, Options: options})
	if changed.Error != "" || changed.Chat.Workdir != workdir || changed.Chat.Speed != "fast" {
		t.Fatal(changed)
	}
	count := 0
	for _, row := range store.chats {
		if row.ID == create.ChatID {
			count++
		}
	}
	if count != 1 {
		t.Fatal(count)
	}
}
