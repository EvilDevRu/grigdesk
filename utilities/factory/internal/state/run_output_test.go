package state

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

// TestRunOutputPublication связывает запись с текущей эпохой и данными проверки.
// Нельзя подложить иной файл между проверкой и публикацией или опубликовать старый run.
func TestRunOutputPublication(t *testing.T) {
	f := seedHistoricalAttempt(t)
	s := f.store
	id := RunIdentity{Task: "51", Attempt: f.active, Stage: "TESTS", ID: "first", Epoch: 1}
	token, _, err := s.BeginRun(id)
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Dir(s.StatusRequestDir(id))
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"", "../state", "plan", "testsDigest\nreport"} {
		if _, err := s.NewRunOutput(id, key); err == nil {
			t.Fatalf("неизвестный выход %q принят", key)
		}
	}
	out, err := s.NewRunOutput(id, "testsDigest")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.NewRunOutput(id, "testsDigest"); err == nil {
		t.Fatal("каталог эпохи переиспользован")
	}
	if _, err := out.Freeze(); err == nil {
		t.Fatal("проверка до сдачи")
	}
	if _, err := s.ApplyRunResult(id, token, "done", "файлы готовы", ""); err != nil {
		t.Fatal(err)
	}
	if _, err := out.Freeze(); err == nil {
		t.Fatal("пустая сдача принята")
	}
	for _, data := range [][]byte{{0}, {0xff}, []byte("  "), bytes.Repeat([]byte("X"), metadataBytes+1)} {
		if err := os.WriteFile(out.Path(), data, 0644); err != nil {
			t.Fatal(err)
		}
		if _, err := out.Freeze(); err == nil {
			t.Fatalf("недопустимые данные, длина %d", len(data))
		}
	}
	if err := os.Remove(out.Path()); err != nil {
		t.Fatal(err)
	}
	target := filepath.Join(dir, "external")
	if err := os.WriteFile(target, []byte("соседний"), 0600); err != nil {
		t.Fatal(err)
	}
	for _, link := range []func(string, string) error{os.Symlink, os.Link} {
		if err := link(target, out.Path()); err != nil {
			t.Fatal(err)
		}
		if _, err := out.Freeze(); err == nil {
			t.Fatal("принята ссылка")
		}
		if err := os.Remove(out.Path()); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(out.Path(), []byte("первый"), 0644); err != nil {
		t.Fatal(err)
	}
	checked, err := out.Freeze()
	if err != nil {
		t.Fatal(err)
	}
	defer os.Remove(checked.Target.Path)
	if err := os.WriteFile(out.Path(), []byte("подмена"), 0644); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := checked.Publish(); err != nil {
			t.Fatal(err)
		}
	}
	canonical := filepath.Join(s.StateDir, "t51.tests.sha256")
	for _, file := range []string{checked.Target.Path, canonical} {
		if value, err := os.ReadFile(file); err != nil || string(value) != "первый" {
			t.Fatalf("проверка и витрина разошлись: %q, %v", value, err)
		}
	}
	next := id
	next.ID, next.Epoch = "second", 2
	if _, _, err := s.BeginRun(next); err != nil {
		t.Fatal(err)
	}
	if out.Match(s, next) {
		t.Fatal("каталог перешёл другому запуску")
	}
	if err := checked.Publish(); !errors.Is(err, ErrConflict) {
		t.Fatalf("поздняя публикация: %v", err)
	}
	if _, err := out.Freeze(); !errors.Is(err, ErrConflict) {
		t.Fatalf("запоздавшая проверка: %v", err)
	}
}
