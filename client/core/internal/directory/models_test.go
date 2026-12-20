package directory

import (
	"encoding/json"
	"math"
	"slices"
	"testing"
)

// Номера попадают и в каталог, и в запрос рабочего контекста.
// Точки, разделители пути и слишком длинные значения недопустимы в обоих местах.
func TestTaskNumber(t *testing.T) {
	if !ValidTask("1") || !ValidTask("1234567890123456789") {
		t.Error("Пропущен номер допустимой длины")
	}
	for _, id := range []string{"", "1.2", "1/2", " 5", "12345678901234567890"} {
		if ValidTask(id) {
			t.Errorf("Принято %q", id)
		}
	}
}

// Строковые и числовые номера должны одинаково подходить для маршрута API.
// Большие значения сохраняют цифры, дроби и отрицательные числа отклоняются.
func TestTaskString(t *testing.T) {
	for _, test := range []struct {
		value any
		want  string
	}{
		{"15", "15"},
		{json.Number("100000000014"), "100000000014"},
		{json.Number("1234567890123456789"), "1234567890123456789"},
		{float64(100000000014), "100000000014"},
		{float64(1e6), "1000000"},
		{int64(1000000), "1000000"},
		{"9/other", ""},
		{json.Number("1.5"), ""},
		{float64(1.5), ""},
		{float64(-1), ""},
		{math.Inf(1), ""},
		{math.NaN(), ""},
		{nil, ""},
	} {
		id, ok := TaskString(test.value)
		if id != test.want || ok != (test.want != "") {
			t.Errorf("Номер %T(%v): получено (%q, %t), ожидалось %q", test.value, test.value, id, ok, test.want)
		}
	}
}

// Режимы доступа и скорости берутся из возможностей исполнителя.
// Фильтрация для формы не должна менять исходный каталог других потребителей.
func TestVisibleModels(t *testing.T) {
	first := Provider{
		ID:        "first",
		Available: true,
		Models: []Model{
			{ID: "one", Speeds: []string{"fast", "old"}},
			{ID: "disabled", Hidden: true},
			{ID: "tool", NonChat: true},
		},
		Modes: []Mode{{ID: "read"}, {ID: "explicit", Explicit: true}, {ID: "admin"}},
		PermissionModesRequiringExplicitSelection: []string{"admin"},
	}
	first.ChatSpeed.Modes = []string{"standard", "fast", "unknown"}
	second := first
	disabled := false
	second.ChatEnabled = &disabled
	models := AvailableModels([]Provider{first, second, {}})
	if len(models) != 1 || models[0].Provider != "first" || models[0].ID != "one" ||
		!slices.Equal(models[0].Modes, []Mode{{ID: "read"}}) ||
		!slices.Equal(models[0].Speeds, []string{"standard", "fast"}) {
		t.Fatal(models)
	}
	if first.Models[0].Provider != "" || !slices.Equal(first.Models[0].Speeds, []string{"fast", "old"}) {
		t.Fatal(first.Models)
	}
}
