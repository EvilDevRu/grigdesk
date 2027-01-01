package route

import (
	"encoding/json"
	"strings"
	"testing"
)

// TestProfileTestsPolicy проверяет независимый приём политики движком.
// Вход может быть получен из уже опубликованного каталога без проверки текущим сервером.
func TestProfileTestsPolicy(t *testing.T) {
	for _, tc := range []struct {
		executor, phase, filesystem string
		id                          any
		valid                       bool
	}{
		{"agent", "main", "state-only", "form-cases", true},
		{"agent", "tail", "state-only", "smoke", true},
		{"agent", "main", "workspace-write", "form-cases", false},
		{"command", "main", "state-only", "form-cases", false},
		{"agent", "bootstrap", "state-only", "form-cases", false},
		{"agent", "main", "state-only", "test --all", false},
		{"agent", "main", "state-only", nil, false},
	} {
		node := object{
			"executor": tc.executor, "phase": tc.phase,
			"policy": object{"filesystem": tc.filesystem, "profileTests": tc.id},
			"fanout": object{"mode": "single", "maxExecutors": json.Number("1"), "degrade": "forbid"},
			"retry": object{"noResult": json.Number("0"), "productFailure": json.Number("0"),
				"providerFailure": object{"attempts": json.Number("0"), "strategy": "none"}},
		}
		err := validateRunPolicy(node, "узел")
		if (err == nil) != tc.valid || err != nil && !strings.Contains(err.Error(), "profileTests") {
			t.Fatalf("политика %+v: %v", tc, err)
		}
	}
}
