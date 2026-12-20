package chats

import (
	"testing"

	"grigdesk.local/tools/client/core/internal/chat"
)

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
