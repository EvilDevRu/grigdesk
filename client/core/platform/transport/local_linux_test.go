//go:build linux && !android

package transport

import (
	"os"
	"testing"

	"grigdesk.local/tools/client/core/internal/testserver"
)

// При неверных правах или ссылке на ключ клиент прекращает вход,
// даже когда файл можно прочитать от имени текущего пользователя.
func TestPrivateKey(t *testing.T) {
	path := testserver.Prepare(t)
	if windowKey(1) != testserver.Key {
		t.Fatal("Тестовый ключ недоступен")
	}
	if err := os.Chmod(path, 0644); err != nil {
		t.Fatal(err)
	}
	if windowKey(1) != "" {
		t.Fatal("Неприватный файл принят")
	}
	if err := os.Chmod(path, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(path, path+"-link"); err != nil {
		t.Fatal(err)
	}
	t.Setenv("GRIGDESK_WINDOW_KEY_PATH", path+"-link")
	if windowKey(1) != "" {
		t.Fatal("Ссылка принята")
	}
}
