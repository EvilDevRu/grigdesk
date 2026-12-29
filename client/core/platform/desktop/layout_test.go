package desktop

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

// Проверяем выбор установки независимо от ОС машины, запускающей тест.
// Путь с пробелами нужен для обоих вариантов установщика.
func TestDesktopLayout(t *testing.T) {
	for _, item := range []struct{ platform, binary, suffix string }{
		{"windows", "client/GrigDesk.exe", ".exe"},
		{"darwin", "GrigDesk.app/Contents/MacOS/GrigDesk", ""},
	} {
		t.Run(item.platform, func(t *testing.T) {
			base, err := filepath.EvalSymlinks(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			dir := filepath.Join(base, "GrigDesk Test")
			file := filepath.Join(dir, item.binary)
			if _, err := resolve(file, item.platform); !errors.Is(err, os.ErrNotExist) {
				t.Fatal("remote без backend", err)
			}
			root := filepath.Join(dir, "backend")
			for _, name := range []string{"engine/bin/factory" + item.suffix,
				"runtime/node/bin/node" + item.suffix, "server/desktop.cjs"} {
				path := filepath.Join(root, name)
				if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
					t.Fatal(err)
				}
				if _, err := resolve(file, item.platform); !errors.Is(err, os.ErrInvalid) {
					t.Fatal("неполный backend должен останавливать запуск", err)
				}
				if err := os.WriteFile(path, []byte("test"), 0600); err != nil {
					t.Fatal(err)
				}
			}
			found, err := resolve(file, item.platform)
			if err != nil || found.Root != root || filepath.Base(found.Node) != "node"+item.suffix {
				t.Fatal("пара не найдена", found, err)
			}
			if runtime.GOOS != "windows" {
				if err := os.Remove(found.Node); err != nil {
					t.Fatal(err)
				}
				if err := os.Symlink(found.Factory, found.Node); err != nil {
					t.Fatal(err)
				}
				if _, err := resolve(file, item.platform); !errors.Is(err, os.ErrInvalid) {
					t.Fatal("ссылка вместо Node", err)
				}
			}
		})
	}
}
