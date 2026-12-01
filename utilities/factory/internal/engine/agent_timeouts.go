package engine

import (
	"bytes"
	"encoding/json"
	"fmt"
	"time"

	config "grigdesk.local/tools/config/factory"
)

type agentTimeouts struct {
	Idle    time.Duration
	Ceiling time.Duration
}

// parseAgentTimeouts проверяет обе длительности выбранной строки конфигурации.
// Нулевой потолок означает отсутствие абсолютного лимита, idle всегда положителен.
func parseAgentTimeouts(raw json.RawMessage) (agentTimeouts, error) {
	var entry struct {
		Idle    string  `json:"idle"`
		Ceiling *string `json:"ceiling"`
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&entry); err != nil {
		return agentTimeouts{}, err
	}
	idle, err := time.ParseDuration(entry.Idle)
	if err != nil || idle <= 0 {
		return agentTimeouts{}, fmt.Errorf("idle должен быть положительной длительностью")
	}
	var ceiling time.Duration
	if entry.Ceiling != nil {
		ceiling, err = time.ParseDuration(*entry.Ceiling)
		if err != nil || ceiling <= 0 {
			return agentTimeouts{}, fmt.Errorf("ceiling должен быть положительной длительностью или null")
		}
	}
	return agentTimeouts{Idle: idle, Ceiling: ceiling}, nil
}

// agentTimeouts выбирает класс закреплённого узла и применяет настройку владельца сервера.
// Повреждённое переопределение оставляет в силе проверенный дефолт выбранного класса.
func (r LaunchRequest) agentTimeouts(class, stage string) (agentTimeouts, error) {
	const standard = "standard"
	warn := func(message string) {
		message = stage + ": предупреждение о таймауте агента — " + message
		writeRouteLog(r, message)
		if r.Log != nil {
			fmt.Fprintln(r.Log, message)
		}
	}

	var defaults map[string]json.RawMessage
	if err := json.Unmarshal([]byte(config.AgentTimeoutDefaults()), &defaults); err != nil {
		return agentTimeouts{}, fmt.Errorf("повреждена таблица классов таймаута агента: %w", err)
	}
	if _, known := defaults[class]; !known {
		warn(fmt.Sprintf("класс %q отсутствует или неизвестен, используется standard", class))
		class = standard
	}
	if r.AgentTimeouts != "" {
		var overrides map[string]json.RawMessage
		err := json.Unmarshal([]byte(r.AgentTimeouts), &overrides)
		if err != nil || overrides == nil {
			warn("GRIGDESK_FACTORY_AGENT_TIMEOUTS должен содержать JSON-объект, используются дефолты")
		} else if raw, exists := overrides[class]; exists {
			if timeout, err := parseAgentTimeouts(raw); err == nil {
				return timeout, nil
			}
			warn(fmt.Sprintf("некорректная настройка класса %q, используется дефолт", class))
		}
	}
	timeout, err := parseAgentTimeouts(defaults[class])
	if err != nil {
		return agentTimeouts{}, fmt.Errorf("повреждён стандартный набор настроек класса %q: %w", class, err)
	}
	return timeout, nil
}
