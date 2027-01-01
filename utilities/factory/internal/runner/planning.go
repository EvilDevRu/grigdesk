package runner

import (
	"path/filepath"
	"runtime"
	"strings"
)

type PlannedAccess struct {
	Providers    []string
	NoNetwork    []string
	Browser      bool
	BrowserModes []string
}

// PlannedAccess берёт только прошедших допуск исполнителей в порядке их выбора.
// Обещаем браузер лишь при наличии транспорта на каждой доступной позиции цепочки.
func (input DispatchRequest) PlannedAccess(browserPolicy string) PlannedAccess {
	env := environmentMap(input.Environment)
	available := browserPolicy == "allow"
	for _, key := range []string{
		"GRIGDESK_BROWSER_NODE", "GRIGDESK_BROWSER_HELPER", "GRIGDESK_BROWSER_RELAY_SOCKET",
	} {
		available = available && filepath.IsAbs(env[key])
	}

	var access PlannedAccess
	for _, provider := range input.ProviderChain() {
		if input.Ready != nil && !input.Ready[provider] {
			continue
		}
		access.Providers = append(access.Providers, provider)
		deferred := provider != "claude" || env["RUNNER_CLAUDE_SETTINGS"] == ""
		available = available && supportsBrowser(provider, deferred)
		if provider == "codex" && runtime.GOOS == "linux" &&
			(input.Shared || input.Filesystem == "state-only") {
			access.NoNetwork = append(access.NoNetwork, provider)
		}
	}
	access.Browser = available && len(access.Providers) > 0
	if access.Browser {
		for _, mode := range strings.Fields(env["GRIGDESK_BROWSER_MODES"]) {
			switch mode {
			case "offline", "visibility", "grid", "hover", "enter", "upload-csv", "request-log":
				access.BrowserModes = append(access.BrowserModes, mode)
			}
		}
	}
	return access
}
