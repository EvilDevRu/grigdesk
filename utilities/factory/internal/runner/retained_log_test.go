package runner

import (
	"os"
	"path/filepath"
	"testing"
)

func TestRetainedLogRejectsReplacement(t *testing.T) {
	run := Run{Dir: t.TempDir()}
	logs, err := run.openLogs("codex")
	if err != nil {
		t.Fatal(err)
	}
	defer logs.close()
	const name = "events.jsonl"
	if _, err := logs.events.WriteString("исходный поток\n"); err != nil {
		t.Fatal(err)
	}
	if data, err := logs.readRetained(name, logs.events, 1024); err != nil || string(data) != "исходный поток\n" {
		t.Fatalf("прочитано %q, ошибка %v", data, err)
	}
	file := filepath.Join(run.Dir, name)
	if err := os.Rename(file, file+".retained"); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, []byte("другой поток\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if data, err := logs.readRetained(name, logs.events, 1024); err == nil || data != nil {
		t.Fatalf("заменённое имя потока принято: %q, ошибка %v", data, err)
	}
	if data, err := os.ReadFile(file); err != nil || string(data) != "другой поток\n" {
		t.Fatalf("замена изменилась: %q, ошибка %v", data, err)
	}
}
