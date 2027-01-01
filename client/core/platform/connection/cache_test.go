package connection

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// После перехода на каталог в памяти не оставляем копий старой версии.
// Похожие имена и каталоги рядом с профилями не относятся к кэшу.
func TestRemoveLegacyPreviews(t *testing.T) {
	m := testManager(t)
	names := []string{
		"preview-local_8123.json",
		"preview-" + strings.Repeat("a", 64) + ".json",
		"preview-local_notes.json",
		"preview-local_8123.json.bak",
		"preview-" + strings.Repeat("x", 64) + ".json",
		"8123.json",
	}
	for _, name := range names {
		if err := os.WriteFile(filepath.Join(m.dir, name), []byte("old"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	folder := filepath.Join(m.dir, "preview-local_8001.json")
	if err := os.Mkdir(folder, 0700); err != nil {
		t.Fatal(err)
	}

	if reply := m.load(); reply.Error != "" {
		t.Fatal(reply.Error)
	}
	for index, name := range names {
		_, err := os.Stat(filepath.Join(m.dir, name))
		if index < 2 && !os.IsNotExist(err) || index >= 2 && err != nil {
			t.Error(name, err)
		}
	}
	if _, err := os.Stat(folder); err != nil {
		t.Fatal(err)
	}
}
