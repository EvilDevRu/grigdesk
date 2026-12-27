package chat

import (
	"encoding/json"
	"testing"

	"grigdesk.local/tools/client/core/internal/linechanges"
)

// Многофайловый вызов несёт отдельную правку на каждый файл. Заголовки
// unified patch не считаются, создание и удаление сохраняют вид, а сокращённый
// патч показывает свой маркер.
func TestActionChanges(t *testing.T) {
	var m Message
	err := json.Unmarshal([]byte(`{
		"role":"assistant", "steps":[
			{"k":"tool","id":"e1","name":"Edit","title":"2 файла","at":5,
			 "changes":[
				{"path":"/repo/NewFile.qml","kind":"add","diff":"line1\nline2\n"},
				{"path":"/repo/OldFile.qml","kind":"delete","diff":"@"},
				{"path":"/repo/ChatPage.qml","kind":"update","diff":"diff --git a/ChatPage.qml b/ChatPage.qml\n--- a/ChatPage.qml\n+++ b/ChatPage.qml\n@@ -1,2 +1,2 @@\n-old\n+new\n same\n… сокращено …\n"}
			 ],
			 "omittedChanges":2}
		]}`), &m)
	if err != nil {
		t.Fatal(err)
	}
	rows := m.Public().Actions
	if len(rows) != 1 {
		t.Fatal(rows)
	}
	action := rows[0]
	if len(action.Changes) != 3 || action.OmittedChanges != 2 || !action.Truncated {
		t.Fatal(action)
	}
	add, remove, update := action.Changes[0], action.Changes[1], action.Changes[2]
	if add.Kind != "add" || add.Path != "/repo/NewFile.qml" || add.Added != 2 || add.Removed != 0 ||
		len(add.Rows) != 2 || add.Rows[0].Kind != "add" {
		t.Fatal(add)
	}
	if remove.Kind != "delete" || remove.Path != "/repo/OldFile.qml" || remove.Removed != 1 {
		t.Fatal(remove)
	}
	if update.Kind != "update" || update.Added != 1 || update.Removed != 1 || !update.Truncated ||
		len(update.Rows) != 4 || update.Rows[3].Kind != "truncated" {
		t.Fatal(update)
	}
	for _, row := range update.Rows {
		if row.Text == "diff --git a/ChatPage.qml b/ChatPage.qml" || row.Text == "--- a/ChatPage.qml" {
			t.Fatalf("заголовок patch попал в строки: %+v", row)
		}
	}
	if action.Added != 3 || action.Removed != 2 || action.ChangeKind != "" {
		t.Fatal(action)
	}
}

// Старая форма diff.old/new и позднее обновление с тем же id вызова остаются
// одной строкой; последний патч заменяет предыдущий.
func TestLegacyDiffAndLateUpdate(t *testing.T) {
	var m Message
	err := json.Unmarshal([]byte(`{
		"role":"assistant", "steps":[
			{"k":"tool","id":"e1","name":"Edit","title":"MessageRow.qml",
			 "files":["/repo/MessageRow.qml"],"diff":{"old":"a\nb","new":"a\nc"},"at":10},
			{"k":"tool","id":"e1","name":"Edit","title":"MessageRow.qml",
			 "files":["/repo/MessageRow.qml"],
			 "changes":[{"path":"/repo/MessageRow.qml","kind":"update",
			 "diff":{"old":"a\nb\nc\n","new":"a\nc\nd\n"}}],"at":11},
			{"k":"res","id":"e1","ok":true}
		]}`), &m)
	if err != nil {
		t.Fatal(err)
	}
	rows := m.Public().Actions
	if len(rows) != 1 {
		t.Fatal(rows)
	}
	action := rows[0]
	if action.Detail != "MessageRow.qml" || action.Status != "done" || action.ChangeKind != "update" ||
		len(action.Changes) != 1 || action.Changes[0].Path != "/repo/MessageRow.qml" ||
		action.Changes[0].Added != 1 || action.Changes[0].Removed != 1 ||
		action.Added != 1 || action.Removed != 1 {
		t.Fatal(action)
	}
	if !hasChangeText(action.Changes[0].Rows, "d") {
		t.Fatal(action.Changes[0].Rows)
	}
}

// Без явного вида выводим создание или удаление по сторонам старого диффа.
// Повторная нормализация при чтении changes не должна менять этот вывод.
func TestDiffObjectInfersKind(t *testing.T) {
	for kind, diff := range map[string]json.RawMessage{
		"add":    json.RawMessage(`{"new":"строка"}`),
		"delete": json.RawMessage(`{"old":"строка"}`),
	} {
		change, ok := parseDiffRaw(diff, "")
		if !ok || change.Kind != kind {
			t.Errorf("%s: вид %+v вместо %q", diff, change, kind)
		}
	}
}

// Файлы без патча сохраняют пути, чтобы интерфейс показал недоступность диффа
// и не угадывал пути из аргументов команды.
func TestFilesWithoutDiff(t *testing.T) {
	var m Message
	err := json.Unmarshal([]byte(`{
		"role":"assistant", "steps":[
			{"k":"tool","id":"w1","name":"Write","title":"NewFile.qml",
			 "sub":"/repo/NewFile.qml","files":["/repo/NewFile.qml"],"at":1},
			{"k":"res","id":"w1","ok":true}
		]}`), &m)
	if err != nil {
		t.Fatal(err)
	}
	action := m.Public().Actions[0]
	if action.ChangeKind != "add" || len(action.Files) != 1 ||
		action.Files[0] != "/repo/NewFile.qml" || len(action.Changes) != 0 {
		t.Fatal(action)
	}
}

func hasChangeText(rows []linechanges.Row, text string) bool {
	for _, row := range rows {
		if row.Text == text {
			return true
		}
	}
	return false
}
