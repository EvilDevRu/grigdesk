package chat

import (
	"encoding/json"
	"testing"
)

// В проекции нет тела команд, путей вложений и неструктурированных шагов.
// Повтор имени и технические каталоги не попадают в перечень ответа.
func TestToolFiles(t *testing.T) {
	m := Message{
		Role: "assistant",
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

// Финал иногда обновляет тот же assistant-block, даже если шагов в нём нет.
// Одна роль или соседство сообщений сами по себе не позволяют свернуть текст.
func TestHistoryIdentity(t *testing.T) {
	m := Message{
		Role:    "assistant",
		Kind:    "assistant-block",
		RunID:   "run",
		BlockID: "block",
		At:      123,
		ModelRef: &ModelRef{
			Provider: "A",
			Model:    "one",
		},
		ActualModel: "one-42",
	}
	row := m.Public()
	if !row.Intermediate || row.RunID != "run" || row.BlockID != "block" ||
		row.SentAt != 123 || row.Provider != "A" || row.Model != "one" || row.ActualModel != "one-42" {
		t.Fatal(row)
	}

	m.Steps = []Step{}
	if m.Public().Intermediate {
		t.Fatal("Финал с пустым списком шагов сворачивается как пояснение")
	}
	m.Steps = []Step{{Kind: "tool", ID: "first", Name: "Bash"}}
	if m.Public().Intermediate {
		t.Fatal("Старая запись с шагами должна оставаться самостоятельной")
	}
	m.ServerCanonical = true
	if row := m.Public(); !row.Intermediate || len(row.Actions) != 1 {
		t.Fatal("Снимок шагов до итога не должен завершать ход", row)
	}
	m.Kind = ""
	if m.Public().Intermediate {
		t.Fatal("Сервер уже объединил этот блок с итогом")
	}
	m.Kind = "assistant-block"
	m.Steps = nil
	m.FinalID = m.BlockID
	if m.Public().Intermediate {
		t.Fatal("Финал не распознан по идентификатору")
	}

	m.FinalID = ""
	m.Stopped = true
	if m.Public().Intermediate {
		t.Fatal("Остановленный блок сворачивается как пояснение")
	}

	m.Stopped = false
	m.Attachments = []Attachment{
		{
			Name: "report.txt",
		},
	}
	if m.Public().Intermediate {
		t.Fatal("Блок с вложением сворачивается как пояснение")
	}

	m.Attachments = nil
	m.Role = "user"
	m.Steps = []Step{
		{
			Kind: "tool",
			Name: "fake",
		},
	}
	if row := m.Public(); row.Provider != "" || row.RunID != "" || len(row.Actions) > 0 {
		t.Fatal(row)
	}
}

// Первый шаг исполнителя заполняет только пропуски в истории. Повторный запуск
// и модель из необязательного поля нестандартного вида не подменяют автора.
func TestHistoryStart(t *testing.T) {
	var m Message
	err := json.Unmarshal([]byte(`{"role":"assistant","at":8000,"steps":[
		{"k":"note","at":50},{"k":"start","at":100,"model":"first"},
		{"k":"start","at":200,"model":"second"}
	]}`), &m)
	if err != nil {
		t.Fatal(err)
	}
	if row := m.Public(); row.Model != "first" || row.StartedAt != 100 || row.SentAt != 8000 {
		t.Fatal(row)
	}
	m.StartedAt = 60
	m.ActualModel = "real"
	if row := m.Public(); row.Model != "" || row.ActualModel != "real" || row.StartedAt != 60 {
		t.Fatal(row)
	}
	m.ActualModel = ""
	m.Steps[1].Model = json.RawMessage(`{"unknown":true}`)
	if row := m.Public(); row.Model != "" || row.StartedAt != 60 {
		t.Fatal(row)
	}
}

// Проверяем очередность разных инструментов с одинаковым именем и неполные данные.
// Результаты могут прийти в обратном порядке. В текстовом шаге остаётся только якорь.
func TestActionResults(t *testing.T) {
	var m Message
	err := json.Unmarshal([]byte(`{
		"role":"assistant", "steps":[
			{"k":"note","truncated":true,"dropped":17,"text":"hidden"},
			{"k":"tool","id":"a","name":"read","at":100},
			{"k":"text","id":"p","text":"hidden"},
			{"k":"tool","id":"b","name":"read","at":200},
			{"k":"tool","id":"a","name":"read_file","at":300},
			{"k":"res","id":"b","ok":true},
			{"k":"res","id":"b","ok":true,"exitCode":3},
			{"k":"res","id":"a","exitCode":0},
			{"k":"tool","id":"a","at":400},
			{"k":"tool","id":"c","name":"read"},
			{"k":"tool","id":"c","at":500},
			{"k":"res","id":"d","ok":true},
			{"k":"res","id":"c","text":"hidden"},
			{"k":"tool","name":"read"},
			{"k":"tool","name":"read"},
			{"k":"res","ok":true}
		]
	}`), &m)
	if err != nil {
		t.Fatal(err)
	}
	rows := m.Public().Actions
	if len(rows) != 7 || rows[0].Dropped != 17 || rows[1].Status != "done" || rows[1].At != 100 ||
		rows[1].Title != "read_file" || rows[2].Anchor != "p" || rows[2].Title != "" ||
		rows[3].Status != "failed" || rows[4].At != 500 || rows[4].Status != "" ||
		rows[5].Status != "" || rows[6].Status != "" {
		t.Fatal(rows)
	}
}

// Уточнение человека остаётся в пределах своего запуска и сохраняет messageId,
// а подготовленные ссылки извлекаются только из ответа агента без дублей.
func TestHistoryInTurnAndResults(t *testing.T) {
	clarification := Message{
		Role: "user", Kind: "in-turn", Text: "уточнение", RunID: "run",
		MessageID: "note-1", ParentTurn: "host", SentAt: 25,
	}
	row := clarification.Public()
	if !row.InTurn || row.RunID != "run" || row.MessageID != "note-1" ||
		row.SentAt != 25 || len(row.Results) != 0 {
		t.Fatal(row)
	}
	answer := Message{
		Role: "assistant",
		Text: "[a](/run/a.md) [a](/run/a.md) [outside](https://example.test/a.md) " +
			"[bad](/api/chat/attachment/a.wav) [video.ts](src/video.ts) [clip](clip.mp4)",
		SentAt: 40,
	}
	results := answer.Public().Results
	if len(results) != 2 || results[0].Path != "/run/a.md" ||
		results[0].Kind != "markdown" || results[1].Path != "clip.mp4" ||
		results[1].Kind != "video" {
		t.Fatalf("Результаты: %+v", results)
	}
}
