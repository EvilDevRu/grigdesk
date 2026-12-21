//go:build linux && !android

package application

import (
	"bytes"
	"io"
	"net/http"
	"sync/atomic"
	"testing"

	"grigdesk.local/tools/client/core/internal/testserver"
)

// Вход для пароля SSH передаёт также секреты Telegram. Отложенный JSON
// никогда не должен выполнять такие команды или возвращать серверный текст.
func TestTelegramSecrets(t *testing.T) {
	var count atomic.Int32
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		count.Add(1)
		if r.URL.Path != "/api/telegram/pult/confirm" {
			t.Error("Команда ушла не тому владельцу")
		}
		w.WriteHeader(http.StatusBadRequest)
		io.WriteString(w, `{"error":"pult_code_mismatch","message":"012345"}`)
	})
	request := []byte(`{"module":"telegram","kind":"confirm","botId":42}`)
	secret := []byte("012345")
	result := Login(port, request, secret)

	if string(result) != `{"error":"tgWrongCode"}` || !bytes.Equal(secret, make([]byte, len(secret))) {
		t.Fatal("Некорректный ответ или секрет не очищен")
	}

	raw := []byte(`{"module":"telegram","kind":"confirm","botId":42,"code":"012345"}`)
	result = Read(Begin(), port, raw)

	if count.Load() != 1 || bytes.Contains(result, []byte("012345")) {
		t.Fatal("Секрет попал в обычную очередь")
	}
}
