package application

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"grigdesk.local/tools/client/core/modules/docker"
	"grigdesk.local/tools/client/core/modules/relay"
	"grigdesk.local/tools/client/core/modules/ssh"
	"grigdesk.local/tools/client/core/modules/telegram"
	"grigdesk.local/tools/client/core/platform/terminal"
	"grigdesk.local/tools/client/core/platform/transport"
)

type Channel = terminal.Channel

// Отдельный вход для реквизитов не позволяет сохранять секрет в отложенном
// JSON. Только перечисленные модули могут принимать секрет через этот вход.
func Login(id uint64, port int, metadata, password []byte) []byte {
	defer clear(password)
	value, ok := requests.Load(id)
	if !ok {
		return []byte(`{"error":"expired"}`)
	}
	defer Cancel(id)

	var header struct{ Module string }
	if !transport.Valid(port) || json.Unmarshal(metadata, &header) != nil {
		return []byte(`{"error":"invalid"}`)
	}
	if header.Module != "relay" && len(password) > 16<<10 {
		return []byte(`{"error":"sshPasswordRequired"}`)
	}
	ctx, cancel := context.WithTimeout(value.(request).ctx, 45*time.Second)
	defer cancel()
	var result any
	switch header.Module {
	case "relay":
		var q relay.Query
		if json.Unmarshal(metadata, &q) == nil {
			result = relay.Credentials(ctx, port, q, password)
		}
	case "ssh":
		var q ssh.Query
		if json.Unmarshal(metadata, &q) == nil {
			result = ssh.Open(ctx, port, q, password)
		}
	case "telegram":
		var q telegram.Query
		if json.Unmarshal(metadata, &q) == nil {
			result = telegram.Secret(ctx, port, q, password)
		}
	}
	if result == nil {
		return []byte(`{"error":"invalid"}`)
	}
	reply, err := json.Marshal(result)
	if err != nil {
		return []byte(`{"error":"invalid"}`)
	}
	return reply
}

// Привязка терминала не может поменять назначение существующего канала.
// Для следующей сессии всегда нужен отдельный дескриптор.
func Attach(port int, id string) *Channel {
	// Двоеточие исключает совпадение с идентификатором сессии SSH.
	if id == "machine:" {
		return terminal.NewChannel(port, "/api/terminal", "", func() terminal.Stream {
			console := terminal.NewConsole("dev", "grigdesk", "GrigDesk")
			return console.Attach(console.Finish)
		})
	}
	if container, ok := strings.CutPrefix(id, "docker:"); ok {
		return docker.Attach(port, container)
	}
	return ssh.NewChannel(port, id)
}
