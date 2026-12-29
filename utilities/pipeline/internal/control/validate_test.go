package control

import (
	"strings"
	"testing"
)

// TestGotoComment проверяет возврат на командный узел без текста.
// Комментарий для агента проходит прежнюю проверку содержимого.
func TestGotoComment(t *testing.T) {
	payload := map[string]any{
		"expectedMobile": map[string]any{
			"profile": "demo", "attempt": "a_" + strings.Repeat("a", 32),
			"node": nil, "state": "stopped", "stop": "human", "sequence": float64(2),
			"headEventHash": strings.Repeat("b", 64), "orchPid": float64(0), "terminal": nil,
		},
	}
	values := map[string]string{"key": "VERIFY"}
	if err := Validate("goto", values, payload); err != nil {
		t.Fatal(err)
	}
	for _, comment := range []string{"", "Проверить ещё раз"} {
		payload["comment"] = comment
		if err := Validate("goto", values, payload); err != nil {
			t.Fatalf("comment=%q: %v", comment, err)
		}
	}
	for _, invalid := range []any{"повреждён\x00", " ", nil} {
		payload["comment"] = invalid
		if err := Validate("goto", values, payload); err == nil {
			t.Fatalf("принят недопустимый comment=%q", invalid)
		}
	}
}

// Передача из обсуждения использует исходный текст доски и массив критериев.
// Другая версия задачи или ручная подмена полей отсекается до сетевого запроса.
func TestDiscussionLaunch(t *testing.T) {
	data := map[string]any{
		"profile":             "demo",
		"route":               "feature",
		"source":              "fixture-a@" + strings.Repeat("1", 64),
		"expectedCatalogHash": strings.Repeat("2", 64),
		"expectedLaunch":      strings.Repeat("3", 64),
		"expectedTask":        strings.Repeat("4", 64),
		"acceptanceCriteria":  []any{"Согласованное уточнение"},
	}
	if err := Validate("launch", nil, data); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"title", "description", "sourceUrl", "messages"} {
		data[key] = "Подмена"
		if err := Validate("launch", nil, data); err == nil {
			t.Error("Не должно приниматься поле", key)
		}
		delete(data, key)
	}
	for _, invalid := range []any{nil, "строка", []any{""}, []any{"  "}, []any{strings.Repeat("a", 2001)}} {
		data["acceptanceCriteria"] = invalid
		if err := Validate("launch", nil, data); err == nil {
			t.Fatal("Приняты неверные критерии", invalid)
		}
	}
	data["acceptanceCriteria"] = []any{}
	data["expectedTask"] = "x"
	if err := Validate("launch", nil, data); err == nil {
		t.Fatal("Неверный формат версии задачи")
	}
}
