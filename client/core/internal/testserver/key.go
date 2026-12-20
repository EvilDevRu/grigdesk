// Package testserver изолирует локальные тесты от рабочих данных GrigDesk.
// Все сетевые сценарии создают ключ только во временном каталоге теста.
package testserver

import (
	"os"
	"path/filepath"
	"testing"
)

const Key = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"

// Ключ создаётся только во временном каталоге теста. Даже при отказе
// его создания программа не может обратиться к установленному GrigDesk.
func Prepare(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	if err := os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "window")
	t.Setenv("GRIGDESK_WINDOW_KEY_PATH", path)
	if err := os.WriteFile(path, []byte(Key), 0600); err != nil {
		t.Fatal(err)
	}
	return path
}
