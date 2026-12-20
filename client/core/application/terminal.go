package application

import (
	"context"
	"encoding/json"
	"time"

	"grigdesk.local/tools/client/core/modules/ssh"
	"grigdesk.local/tools/client/core/platform/transport"
)

type Channel = ssh.Channel

// Отдельный вход для реквизитов не позволяет слать пароль через страницу,
// сохраняющую отложенный JSON. Время учтено для проверки профиля и входа.
func Login(port int, metadata, password []byte) []byte {
	defer clear(password)
	var q ssh.Query
	if !transport.Valid(port) || json.Unmarshal(metadata, &q) != nil {
		return []byte(`{"error":"invalid"}`)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	reply, err := json.Marshal(ssh.Open(ctx, port, q, password))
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
