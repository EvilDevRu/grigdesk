package application

import (
	"encoding/json"
	"testing"
)

// Только целочисленная сводка отображается на рабочем столе Android.
// Неполные ответы и дополнительные строки сервера не меняют подписи виджета.
func TestPipelineWidget(t *testing.T) {
	value := []byte(`{"running":0,"waiting":7,"stalled":3,"state":"other","extra":"hidden"}`)
	result, _ := json.Marshal(widgetSummary(value, ""))
	if string(result) != `{"state":"ok","running":0,"waiting":7,"stalled":3}` {
		t.Fatal("Посторонние данные в сводке")
	}

	for _, invalid := range []string{
		`{"running":1,"waiting":0}`,
		`{"running":null,"waiting":0,"stalled":0}`,
		`{"running":4,"waiting":-1,"stalled":1}`,
		`{"running":4.3,"waiting":2,"stalled":1}`,
	} {
		if got := widgetSummary([]byte(invalid), ""); got.State != "widgetOffline" || got.Running != nil {
			t.Fatal("Повреждённая сводка принята")
		}
	}
	if got := PipelineWidget(t.TempDir(), ""); got != `{"state":"widgetNoMachine"}` {
		t.Fatal(got)
	}
	for failure, state := range map[string]string{
		"access": "widgetPair", "unpaired": "widgetPair", "invalid": "widgetUpdate",
		"keyringUnavailable": "widgetUnlock", "refused": "widgetOffline",
	} {
		if got := widgetSummary(value, failure); got.State != state || got.Stalled != nil {
			t.Fatal(failure, got)
		}
	}
}
