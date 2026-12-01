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
