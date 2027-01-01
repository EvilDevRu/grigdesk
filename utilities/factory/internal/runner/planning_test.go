package runner

import (
	"runtime"
	"slices"
	"strings"
	"testing"

	"grigdesk.local/tools/utilities/factory/internal/state"
)

// TestPlannedAccess связывает полномочия с готовыми провайдерами и явным выбором узла.
// Наличие обычного браузера само по себе не обещает управление сетью на старом сервере.
func TestPlannedAccess(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("транспорт браузера включён на Linux")
	}
	input := DispatchRequest{
		Stage: "BROWSER", Filesystem: "state-only",
		Config:    map[string]string{"PROJECT_RUNNER_PRIMARY": "kimi"},
		Ready:     map[string]bool{"claude": false, "codex": true},
		Selection: state.StageRunnerSelection{Primary: "claude", Failover: []string{"codex"}},
		Environment: []string{
			"GRIGDESK_BROWSER_NODE=/node", "GRIGDESK_BROWSER_HELPER=/helper",
			"GRIGDESK_BROWSER_RELAY_SOCKET=/socket", "RUNNER_CLAUDE_SETTINGS=/external",
		},
	}
	access := input.PlannedAccess("allow")
	if !slices.Equal(access.Providers, []string{"codex"}) || !slices.Equal(access.NoNetwork, access.Providers) ||
		!access.Browser || len(access.BrowserModes) != 0 {
		t.Fatalf("права резерва: %+v", access)
	}
	input.Environment = append(input.Environment,
		"GRIGDESK_BROWSER_MODES=offline visibility grid hover enter upload-csv request-log extra")
	modes := input.PlannedAccess("allow").BrowserModes
	want := []string{"offline", "visibility", "grid", "hover", "enter", "upload-csv", "request-log"}
	if !slices.Equal(modes, want) {
		t.Fatalf("режимы: %v", modes)
	}
	if input.PlannedAccess("forbid").Browser {
		t.Fatal("политика узла пропущена")
	}
	input.Ready["claude"] = true
	if input.PlannedAccess("allow").Browser {
		t.Fatal("браузер не гарантирован для внешних настроек")
	}
	input.Ready["claude"] = false
	input.Environment = nil
	if input.PlannedAccess("allow").Browser {
		t.Fatal("нет транспорта")
	}
}

// TestBrowserHintModes проверяет подсказку для CLI без схемы MCP.
// Наличие транспорта или неизвестной возможности не меняет команды старой сборки.
func TestBrowserHintModes(t *testing.T) {
	scope := browserScope{}
	legacy := scope.promptHint()
	if strings.Contains(legacy, "offline") || strings.Contains(legacy, "action=requests") {
		t.Fatal("старый помощник не умеет выключать сеть и вести журнал запросов")
	}
	scope.run.Environment = []string{
		"GRIGDESK_BROWSER_MODES=offline visibility grid hover enter upload-csv request-log extra",
	}
	hint := scope.promptHint()
	for _, word := range []string{
		"action=network", "action=visibility", "tabId", "pageEpoch", "action=hover", "action=enter",
		"action=upload", "columnheader", "action=requests", "start=true", "truncated=true",
	} {
		if !strings.Contains(hint, word) || strings.Contains(hint, "extra") {
			t.Fatalf("подсказка: %s", hint)
		}
	}
}
