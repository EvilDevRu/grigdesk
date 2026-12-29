package runner

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// Windows разрешает неисполняемый JS только как точку входа пакета MiniMax.
// CMD, файл в проекте и несовпадающий provider остаются закрыты.
func TestMinimaxWindowsEntry(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	directory := filepath.Join(root, "место с пробелами", "node_modules", "@minimax-ai", "code")
	if err := os.MkdirAll(directory, 0700); err != nil {
		t.Fatal(err)
	}
	for _, file := range []string{
		filepath.Join(directory, "cli.js"), filepath.Join(root, "cli.js"), filepath.Join(root, "mcode.cmd"),
	} {
		if err := os.WriteFile(file, []byte("fixture"), 0600); err != nil {
			t.Fatal(err)
		}
		actual, err := providerExecutable("minimax", file)
		if (err == nil) != (filepath.Dir(file) == directory) || err == nil && actual != file {
			t.Errorf("minimax: %s: %v", file, err)
		}
		if _, err := providerExecutable("codex", file); err == nil {
			t.Errorf("неверный тип программы для codex: %s", file)
		}
	}
	if !runnerPathsOverlap(strings.ToUpper(root), directory) || runnerPathsOverlap(root+"2", root) {
		t.Error("ошибка сравнения регистра или разделителя Windows")
	}
}
