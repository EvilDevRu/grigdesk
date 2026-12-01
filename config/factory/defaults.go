package factory

import _ "embed"

// agentTimeouts входит в поставку сервера и автономного CLI.
// Один источник дефолтов позволяет запускать фабрику без сетевого доступа к серверу.
//
//go:embed agent-timeouts.json
var agentTimeouts string

func AgentTimeoutDefaults() string {
	return agentTimeouts
}
