package testfixture

import (
	"os"
	"path/filepath"
	"testing"
)

// GoBuildCache выбирает кэш до замены HOME на каталог отдельной фикстуры.
// Фикстуры сохраняют свои бинарники, а Go повторно использует артефакты сборки.
func GoBuildCache(t testing.TB) string {
	t.Helper()
	if cache := os.Getenv("GOCACHE"); cache != "" {
		return cache
	}
	dir, err := os.UserCacheDir()
	if err != nil {
		t.Fatalf("не удалось определить кэш Go для фикстуры: %v", err)
	}
	return filepath.Join(dir, "go-build")
}
