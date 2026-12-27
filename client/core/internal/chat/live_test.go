package chat

import (
	"reflect"
	"strings"
	"testing"
)

// Живое окно даёт ту же проекцию, что история: пояснения с якорями, вызовы
// с итогами и публичным заголовком, счётчик вытеснения первым действием.
// Текущим остаётся только вызов без результата, а живой вызов без итога
// помечается выполняющимся.
func TestWindowSnapshot(t *testing.T) {
	var w Window
	ok := true
	for _, step := range []Step{
		{Kind: "start", Model: []byte(`"one"`)},
		{Kind: "think", Text: "рассуждение"},
		{Kind: "text", ID: "t1", Text: "Изучу структуру проекта.", At: 10},
		{Kind: "tool", ID: "a", Name: "Read", Title: "Conversation.qml", Sub: "/repo/Conversation.qml", At: 11},
		{Kind: "res", ID: "a", OK: &ok},
		{Kind: "tool", ID: "b", Name: "Bash", Title: "npm test", At: 12},
		{Kind: "res", ID: "b", OK: &ok},
		{Kind: "text", ID: "t2", Text: "Проверю реализацию.", At: 13},
		{Kind: "tool", ID: "c", Name: "mcp__grigdesk-work__grigdesk_help", Title: `{"action":"read"}`, At: 14},
		{Kind: "note", Truncated: true, Dropped: 3},
	} {
		w.Add(step)
	}
	turn := w.Snapshot("run", 5)
	if len(turn.Rows) != 2 || turn.Rows[0].BlockID != "t1" || !turn.Rows[0].Intermediate ||
		turn.Rows[1].RunID != "run" || turn.Rows[1].SentAt != 13 || turn.StartedAt != 5 {
		t.Fatal(turn.Rows, turn.StartedAt)
	}
	want := []Action{
		{Dropped: 3},
		{Anchor: "t1", At: 10},
		{Title: "Read", Key: "a", Detail: "Conversation.qml", Status: "done", At: 11},
		{Title: "Bash", Key: "b", Detail: "npm test", Status: "done", At: 12},
		{Anchor: "t2", At: 13},
		{Title: "mcp__grigdesk-work__grigdesk_help", Key: "c", Status: "running", At: 14},
	}
	if !reflect.DeepEqual(turn.Actions, want) {
		t.Fatalf("действия: %+v, ожидалось %+v", turn.Actions, want)
	}
	if turn.Current == nil || turn.Current.Name != "mcp__grigdesk-work__grigdesk_help" ||
		turn.Current.Detail != "" || turn.Current.Path != "" {
		t.Fatal(turn.Current)
	}

	w.Add(Step{Kind: "tool", ID: "d", Name: "Edit", Title: "Composer.qml", Sub: "/repo/Composer.qml", At: 15})
	if turn = w.Snapshot("run", 5); turn.Current == nil || turn.Current.Name != "Edit" ||
		turn.Current.Detail != "Composer.qml" || turn.Current.Path != "/repo/Composer.qml" {
		t.Fatal(turn.Current)
	}
	w.Add(Step{Kind: "res", ID: "d", OK: &ok})
	// Итог Edit не снимает более ранний вызов справки, который ещё выполняется.
	if turn = w.Snapshot("run", 5); turn.Current == nil ||
		turn.Current.Name != "mcp__grigdesk-work__grigdesk_help" {
		t.Fatal(turn.Current)
	}
	w.Add(Step{Kind: "res", ID: "c", ExitCode: intPtr(1)})
	if turn = w.Snapshot("run", 5); turn.Current != nil {
		t.Fatal("завершённый вызов остался текущим", turn.Current)
	}
	if failed := turn.Actions[5]; failed.Status != "failed" ||
		failed.Title != "mcp__grigdesk-work__grigdesk_help" {
		t.Fatal(failed)
	}
	// Поздняя правка того же вызова обновляет строку, не создавая вторую.
	w.Add(Step{Kind: "tool", ID: "d", Name: "Edit", Title: "Composer.qml",
		Changes: []byte(`[{"path":"Composer.qml","kind":"update","diff":"@@ -1 +1 @@\n-a\n+b"}]`), At: 16})
	if turn = w.Snapshot("run", 5); len(turn.Actions) != 7 ||
		turn.Actions[6].Status != "done" || len(turn.Actions[6].Changes) != 1 ||
		turn.Actions[6].Changes[0].Added != 1 || turn.Actions[6].Changes[0].Removed != 1 {
		t.Fatal(turn.Actions)
	}
}

// Уточнение вызова приходит тем же идентификатором: строка обновляется на месте
// и не дублируется, а вытеснение считается так же, как серверная метка.
func TestWindowUpdatesAndOverflow(t *testing.T) {
	var w Window
	w.Add(Step{Kind: "tool", ID: "a", Name: "Read", At: 1})
	w.Add(Step{Kind: "tool", ID: "a", Name: "Read", Title: "a.qml", At: 2})
	turn := w.Snapshot("run", 0)
	if len(turn.Actions) != 1 || turn.Actions[0].Detail != "a.qml" || turn.Actions[0].At != 1 ||
		turn.Actions[0].Status != "running" {
		t.Fatal(turn.Actions)
	}
	for i := 0; i < MaxLiveSteps; i++ {
		w.Add(Step{Kind: "tool", ID: string(rune(i + 1000)), Name: "Read", At: int64(i + 3)})
	}
	turn = w.Snapshot("run", 0)
	// Вытеснение считает записи, как серверная метка: обе записи вызова «a» ушли.
	if turn.Actions[0].Dropped != 2 || len(turn.Actions) != MaxLiveSteps+1 {
		t.Fatal(turn.Actions[0].Dropped, len(turn.Actions))
	}
	if turn.Current == nil || turn.Current.Path != "" {
		t.Fatal(turn.Current)
	}
	w.Add(Step{Kind: "note", Truncated: true, Dropped: 7})
	if turn = w.Snapshot("run", 0); turn.Actions[0].Dropped != 9 {
		t.Fatal(turn.Actions[0].Dropped)
	}
}

// Точный повтор шага не создаёт копию, а содержательное обновление с тем же
// идентификатором и временем должно дойти до строки действия.
func TestWindowContentUpdateSameTime(t *testing.T) {
	var w Window
	first := Step{Kind: "tool", ID: "a", Name: "Edit", Title: "a.qml", At: 10,
		Changes: []byte(`[{"path":"a.qml","kind":"update","diff":"@@ -1 +1 @@\n-a\n+b"}]`)}
	w.Add(first)
	w.Add(first)
	if turn := w.Snapshot("run", 0); len(turn.Actions) != 1 ||
		len(turn.Actions[0].Changes) != 1 || turn.Actions[0].Changes[0].Added != 1 {
		t.Fatal(turn.Actions)
	}
	second := Step{Kind: "tool", ID: "a", Name: "Edit", Title: "a.qml", At: 10,
		Changes: []byte(`[{"path":"a.qml","kind":"update","diff":"@@ -1 +1 @@\n-old\n+new\n+more"}]`)}
	w.Add(second)
	turn := w.Snapshot("run", 0)
	if len(turn.Actions) != 1 || turn.Actions[0].Added != 2 || turn.Actions[0].Removed != 1 {
		t.Fatal(turn.Actions)
	}
}

// Поздняя команда с тем же временем дополняет короткую подпись даже до результата.
// Повтор без тела не стирает команду, данные прочих инструментов не раскрываются.
func TestActionCommand(t *testing.T) {
	first := Step{Kind: "tool", ID: "b", Name: "Bash", Title: "cat <<EOF", At: 10}
	full := first
	full.Command = first.Title + "\n  " + strings.Repeat("строка ", 50) + "\nEOF\n"
	var w Window
	w.Add(first)
	w.Add(full)
	live := w.Snapshot("run", 0)
	if live.RunID != "run" || len(live.Actions) != 1 || live.Actions[0].Command != full.Command ||
		live.Actions[0].Status != "running" || live.Current.Detail != first.Title {
		t.Fatal(live)
	}

	msg := Message{Role: "assistant", Steps: []Step{
		full, first,
		{Kind: "res", ID: "b", Text: "вывод", ExitCode: intPtr(0)},
		{Kind: "tool", Name: "Read", Command: "данные другого инструмента"},
		{Kind: "tool", Name: "Shell", Lang: "bash", Command: "pwd"},
	}}
	rows := msg.Public().Actions
	if len(rows) != 3 || rows[0].Command != full.Command || rows[0].Status != "done" ||
		rows[1].Command != "" || rows[2].Command != "pwd" {
		t.Fatal(rows)
	}
}

// Разные вызовы с одинаковым именем и заголовком остаются самостоятельными,
// пока у них нет общего идентификатора. Одинаковые id внутри запуска сливаются.
func TestActionIdentity(t *testing.T) {
	var w Window
	w.Add(Step{Kind: "tool", ID: "a", Name: "Edit", Title: "same.qml", At: 1})
	w.Add(Step{Kind: "tool", ID: "b", Name: "Edit", Title: "same.qml", At: 2})
	w.Add(Step{Kind: "tool", Name: "Edit", Title: "same.qml", At: 3})
	w.Add(Step{Kind: "tool", Name: "Edit", Title: "same.qml", At: 3})
	w.Add(Step{Kind: "tool", ID: "a", Name: "Edit", Title: "changed.qml", At: 4})
	turn := w.Snapshot("run", 0)
	if len(turn.Actions) != 4 || turn.Actions[0].Detail != "changed.qml" ||
		turn.Actions[1].Detail != "same.qml" || turn.Actions[2].Detail != "same.qml" ||
		turn.Actions[3].Detail != "same.qml" {
		t.Fatal(turn.Actions)
	}
}

// Заголовок вызова публикуется только в виде, пригодном для строки: без
// сериализованных аргументов, повтора имени и с границей по символам.
func TestStepDetail(t *testing.T) {
	cases := []struct {
		step Step
		want string
	}{
		{Step{Title: " Conversation.qml "}, "Conversation.qml"},
		{Step{Title: "npm test -- --watch"}, "npm test -- --watch"},
		{Step{Name: "Read", Title: "Read"}, ""},
		{Step{Name: "mcp__grigdesk-work__grigdesk_help", Title: "grigdesk_help"}, ""},
		{Step{Title: `{"action":"read"}`}, ""},
		{Step{Title: `["a"]`}, ""},
		{Step{Title: strings.Repeat("д", 201)}, strings.Repeat("д", 200) + "…"},
		{Step{Title: "   "}, ""},
	}
	for _, c := range cases {
		if got := c.step.Detail(); got != c.want {
			t.Errorf("%q: %q, ожидалось %q", c.step.Title, got, c.want)
		}
	}
	answer := Message{Role: "assistant", Steps: []Step{
		{Kind: "tool", ID: "a", Name: "Read", At: 1},
		{Kind: "tool", ID: "a", Name: "Read", Title: "b.qml"},
		{Kind: "res", ID: "a"},
	}}
	rows := answer.Public().Actions
	if len(rows) != 1 || rows[0].Detail != "b.qml" || rows[0].Status != "" {
		t.Fatal(rows)
	}
}

func intPtr(value int) *int {
	return &value
}
