package state

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// Если запуск оборвётся до публикации владельца, предыдущая скорость
// не должна остаться у новой эпохи. У соседнего узла сохраняется свой режим.
func TestStageSpeedStartsUnknown(t *testing.T) {
	fixture := seedHistoricalAttempt(t)
	fields := []ProjectionField{
		{Key: "SPEED_ACTUAL_BUILD", Value: "ultrafast"},
		{Key: "SPEED_ACTUAL_PLAN", Value: "fast"},
	}
	if err := fixture.store.UpdateProjection("51", fixture.active, fields); err != nil {
		t.Fatal(err)
	}

	id := RunIdentity{
		Task:    "51",
		Attempt: fixture.active,
		Stage:   "BUILD",
		ID:      "second",
		Epoch:   2,
	}
	if _, rc, err := fixture.store.BeginRun(id); err != nil || rc != 0 {
		t.Fatalf("не удалось начать эпоху: rc=%d %v", rc, err)
	}

	raw, err := os.ReadFile(filepath.Join(fixture.store.StateDir, "t51.pipeline"))
	if err != nil || !strings.Contains(string(raw), "SPEED_ACTUAL_BUILD=\n") ||
		!strings.Contains(string(raw), "SPEED_ACTUAL_PLAN=fast\n") {
		t.Fatalf("скорости этапов после смены эпохи: %q, %v", raw, err)
	}
}

// Активная витрина рождается в активном файле, даже когда архив уже хранит витрину
// прежней попытки. Прежняя запись шла по правилу archive lookup в найденный путь, и
// после sandbox/retry новая попытка всю дорогу писала в archive/t<TASK>.pipeline:
// сервер не видел прогон и держал fail-closed маркер запуска до перезапуска.
func TestProjectionWriteNeverTargetsArchive(t *testing.T) {
	fixture := seedHistoricalAttempt(t)
	archive := filepath.Join(fixture.store.StateDir, "archive")

	if err := os.Mkdir(archive, 0700); err != nil {
		t.Fatal(err)
	}
	frozen := "ATTEMPT_ID=" + fixture.completed + "\nPLAN=done\nRESULT=completed\n"
	archived := filepath.Join(archive, "t51.pipeline")
	if err := os.WriteFile(archived, []byte(frozen), 0600); err != nil {
		t.Fatal(err)
	}

	first := []ProjectionField{{Key: "ORCH_PID", Value: "123"}}
	if err := fixture.store.UpdateProjection("51", fixture.active, first); err != nil {
		t.Fatalf("первая проекция не записана: %v", err)
	}
	activeFile := filepath.Join(fixture.store.StateDir, "t51.pipeline")
	active, err := os.ReadFile(activeFile)
	if err != nil {
		t.Fatalf("активная витрина не создана: %v", err)
	}
	text := string(active)
	if !strings.Contains(text, "ORCH_PID=123") || !strings.Contains(text, "ATTEMPT_ID="+fixture.active) {
		t.Fatalf("активная витрина неполная: %s", text)
	}
	if strings.Contains(text, "RESULT=completed") || strings.Contains(text, "PLAN=done") {
		t.Fatalf("поля прежней попытки унаследованы из архива: %s", text)
	}

	second := []ProjectionField{{Key: "PLAN", Value: "running"}}
	if err := fixture.store.UpdateProjection("51", fixture.active, second); err != nil {
		t.Fatalf("вторая проекция не записана: %v", err)
	}
	active, err = os.ReadFile(activeFile)
	text = string(active)
	if err != nil || !strings.Contains(text, "PLAN=running") || !strings.Contains(text, "ORCH_PID=123") {
		t.Fatalf("вторая запись не сохранила прочие поля активной витрины: %s %v", text, err)
	}

	kept, err := os.ReadFile(archived)
	if err != nil || string(kept) != frozen {
		t.Fatalf("архивная витрина изменена: %q %v", kept, err)
	}
}
