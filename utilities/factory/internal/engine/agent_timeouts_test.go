package engine

import (
	"bytes"
	"strings"
	"testing"
	"time"

	"grigdesk.local/tools/utilities/factory/internal/state"
)

// TestAgentTimeoutClass проверяет реальные дефолты и настройки выбранного класса.
// Неизвестный или пустой класс получает standard, включая его серверное переопределение.
func TestAgentTimeoutClass(t *testing.T) {
	const overrides = `{"standard":{"idle":"4m","ceiling":null},"review":{"idle":"5m","ceiling":"2h"}}`
	cases := []struct {
		name, class, config, warning string
		idle, ceiling                time.Duration
	}{
		{name: "planning", class: "planning", idle: 30 * time.Minute},
		{name: "standard", class: "standard", idle: 20 * time.Minute},
		{name: "review", class: "review", idle: 20 * time.Minute},
		{name: "delivery", class: "delivery", idle: 30 * time.Minute},
		{name: "check", class: "check", idle: 30 * time.Minute},
		{name: "test", class: "test", idle: time.Hour},
		{name: "build", class: "build", config: overrides, idle: time.Hour},
		{name: "diagnostic", class: "diagnostic", idle: 90 * time.Minute},
		{name: "browser", class: "browser", idle: 90 * time.Minute},
		{name: "override", class: "review", config: overrides, idle: 5 * time.Minute, ceiling: 2 * time.Hour},
		{name: "unknown", class: "retired", config: overrides,
			idle: 4 * time.Minute, warning: "используется standard"},
		{name: "absent", idle: 20 * time.Minute, warning: "используется standard"},
		{name: "invalid", class: "test", config: `{"test":{"idle":"10m","ceiling":"0s"}}`,
			idle: time.Hour, warning: "некорректная настройка класса"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var log bytes.Buffer
			request := LaunchRequest{
				Store: state.Store{StateDir: t.TempDir()}, Task: "7101", AgentTimeouts: tc.config, Log: &log,
			}
			got, err := request.agentTimeouts(tc.class, "PLAN")
			if err != nil || got.Idle != tc.idle || got.Ceiling != tc.ceiling {
				t.Fatalf("таймауты класса %q: %+v, ошибка %v", tc.class, got, err)
			}
			hasWarning := strings.Contains(log.String(), tc.warning)
			if (tc.warning == "" && log.Len() != 0) || !hasWarning {
				t.Fatalf("диагностика класса %q: %s", tc.class, &log)
			}
		})
	}
}
