package installation

import (
	"os"
	"path/filepath"
	"testing"
)

// Между проверкой и запуском по имени уже может лежать другое поколение.
// Дочерний процесс должен получить исходный файл и переданные ему аргументы.
func TestCommandUsesOpenFile(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "maintenance")
	before := []byte("#!/bin/sh\nprintf 'original %s' \"$*\"\n")
	if err := os.WriteFile(path, before, 0700); err != nil {
		t.Fatal(err)
	}
	file, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	verified := Executable{file: file, path: path}

	if err := os.Rename(path, path+".old"); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("#!/bin/sh\nprintf replacement\n"), 0700); err != nil {
		t.Fatal(err)
	}
	command := verified.CommandContext(t.Context(), "ctl-runtime", "server", "start")
	reply, err := command.CombinedOutput()
	if err != nil || string(reply) != "original ctl-runtime server start" {
		t.Fatal(err, string(reply))
	}
}
