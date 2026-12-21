package application

import (
	"context"
	"encoding/json"
	"time"

	"grigdesk.local/tools/client/core/modules/ssh"
	"grigdesk.local/tools/client/core/modules/telegram"
	"grigdesk.local/tools/client/core/platform/transport"
)

type Channel = ssh.Channel

// Отдельный вход для реквизитов не позволяет сохранять секрет в отложенном
// JSON. Только два известных модуля могут принимать секрет через этот вход.
func Login(port int, metadata, password []byte) []byte {
	defer clear(password)
	var header struct{ Module string }
	if !transport.Valid(port) || json.Unmarshal(metadata, &header) != nil {
		return []byte(`{"error":"invalid"}`)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	var result any
	switch header.Module {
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
	return ssh.NewChannel(port, id)
}
