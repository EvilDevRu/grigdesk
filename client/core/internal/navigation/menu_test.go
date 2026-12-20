package navigation

import (
	"slices"
	"testing"
)

// Встроенные разделы сохраняют свои места. Совпадающие подписи не должны
// влиять на порядок между двумя загрузками одного и того же каталога.
func TestMenu(t *testing.T) {
	card := func(id string, system bool) Plugin {
		return Plugin{ID: id, Enabled: true, System: system, Nav: &Placement{Path: "/", Label: "Tool"}}
	}
	entries := Menu([]Plugin{
		card("chats", false), card("terminal", false), card("ssh", false),
		card("z", false), card("code", true), card("a", false), card("a", false),
	}, []string{"chats"})
	var order []string
	for _, item := range entries {
		order = append(order, item.Group+"/"+item.ID)
	}
	if !slices.Equal(order, []string{"dock/code", "dock/terminal", "rail/a", "rail/z"}) {
		t.Fatal(order)
	}
}
