//go:build !grigdesk_probe

package transport

import (
	"context"
	"net/http"
)

// На телефоне нет локального сервера. Даже явный запрос с номером
// порта не должен искать файл ключа или обращаться к loopback.
func local(context.Context, int) (endpoint, string) {
	return endpoint{}, "unavailable"
}

func forget(*http.Cookie) {
	// На Android локальная сессия не создаётся.
}

// CheckLocal доступна в общем цикле подключения. На Android создать
// локальную машину нельзя, доступны только подтверждённые профили TLS.
func CheckLocal(context.Context, int) string {
	return "unavailable"
}
