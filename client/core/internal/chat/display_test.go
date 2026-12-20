package chat

import (
	"encoding/json"
	"testing"
)

// В проекции нет тела команд, путей вложений и неструктурированных шагов.
// Повтор имени и технические каталоги не попадают в перечень ответа.
func TestToolFiles(t *testing.T) {
	m := Message{
		Role:    "assistant",
		Changed: "other",
		Steps: []Step{
			{Kind: "tool", Files: json.RawMessage("[\"./src/a.go\",\"src/a.go\",\"../other\"]")},
			{Kind: "tool", Files: json.RawMessage("[\"/repo/b.go\",\".git/config\",\"a\\nb\"]")},
			{Kind: "note", Files: json.RawMessage("[\"ignored\"]")},
			{Kind: "tool", Files: json.RawMessage("[123]")},
		},
	}
	if got := m.Public().Changed; got != "src/a.go\n/repo/b.go" {
		t.Errorf("Список файлов %q", got)
	}
	m.Role = "user"
	if m.Public().Changed != "" {
		t.Fatal("Пользовательская реплика объявляет результаты работы инструментов")
	}
}
