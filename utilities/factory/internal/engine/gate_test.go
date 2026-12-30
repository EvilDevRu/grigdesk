package engine_test

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"

	"grigdesk.local/tools/utilities/factory/internal/cli"
	"grigdesk.local/tools/utilities/factory/internal/host"
	"grigdesk.local/tools/utilities/factory/internal/state"
)

func TestGateWorker(t *testing.T) {
	root := os.Getenv("FACTORY_TEST_GATE_ROOT")
	if root == "" {
		t.Skip("дочерний режим только с явным корнем")
	}
	barrier := os.NewFile(3, "release")
	var permit [1]byte
	if _, err := io.ReadFull(barrier, permit[:]); err != nil {
		t.Fatal(err)
	}
	barrier.Close()
	exact := os.Getenv("FACTORY_TEST_GATE_EXPECTED")
	decision := os.Getenv("FACTORY_TEST_GATE_DECISION")
	args := []string{
		testTask, "gate", "--profile", "demo-profile",
		"--routes-dir", filepath.Join(root, "routes"), "--state-dir", filepath.Join(root, "state"),
		"--control-dir", filepath.Join(root, "control"),
	}
	args = append(args, gateOptions(os.Getenv("FACTORY_TEST_GATE_ATTEMPT"), exact, decision)...)
	os.Exit(cli.Run(args, os.Stdout, os.Stderr))
}

// Проверяем штатное закрытие попытки, созданной до переноса хранилища маршрутов.
// После переноса CLI получает новый каталог, а журнал всё ещё содержит старый путь.
func TestAbandonAfterRoutesMove(t *testing.T) {
	f := newRouteFixture(t, false)
	legacy := filepath.Join(f.dir, ".factory", "routes")
	migrated := filepath.Join(f.dir, ".grigdesk", "factory", "routes")
	for _, dir := range []string{legacy, migrated} {
		if err := os.MkdirAll(filepath.Dir(dir), 0700); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Rename(f.routes, legacy); err != nil {
		t.Fatal(err)
	}
	f.routes = legacy
	f.expectStart(t, false)
	id := f.attempt(t)

	if err := os.Rename(legacy, migrated); err != nil {
		t.Fatal(err)
	}
	f.routes = migrated
	if next := f.publish(t, f.catalog, "Новая ревизия после переноса"); next == f.catalog {
		t.Fatal("текущий каталог должен отличаться от закреплённого")
	}

	rc, output := f.run(t, "abandon", "--attempt", id, "--reason", "задача закрыта")
	if rc != 0 || !strings.Contains(output, "abandoned "+id) {
		t.Fatalf("закрытие после переноса: rc=%d %s", rc, output)
	}

	t.Setenv("HOME", f.dir)
	t.Setenv("GRIGDESK_HOME", filepath.Join(f.dir, ".grigdesk"))
	attempt, err := f.store.ReadAttempt(testTask, id)
	if err != nil || attempt.Terminal != "abandoned" || attempt.CatalogHash != f.catalog {
		t.Fatalf("ожидалось закрытие закреплённой попытки: terminal=%s err=%v", attempt.Terminal, err)
	}
}

func TestGateCompetingDecisions(t *testing.T) {
	f := newRouteFixture(t, false)
	f.expectStart(t, false)
	attempt := f.attempt(t)
	before, err := f.store.ReadStage(testTask, attempt)
	if err != nil {
		t.Fatal(err)
	}
	exact := fmt.Sprintf("%d:%s", before.Sequence, before.HeadEventHash)
	in, out, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	defer in.Close()
	defer out.Close()
	a := startGateWriter(t, f, in, attempt, exact, "approved")
	b := startGateWriter(t, f, in, attempt, exact, "rejected")
	if _, err := out.Write([]byte{1, 1}); err != nil {
		t.Fatal(err)
	}
	first, second := a.wait(t), b.wait(t)
	if !(first == 0 && second == 75 || first == 75 && second == 0) {
		t.Fatalf("пара решений %d/%d, ожидались 0 и 75: %s / %s", first, second, a.output, b.output)
	}
	winner := "approved"
	if second == 0 {
		winner = "rejected"
	}
	next := f.assertGateCommit(t, attempt, before, winner)
	logDir := filepath.Join(f.store.StateDir, "logs")
	entries, err := os.ReadDir(logDir)
	if err != nil {
		t.Fatal(err)
	}
	var diagnostic string
	for _, entry := range entries {
		if !entry.IsDir() {
			raw, err := os.ReadFile(filepath.Join(logDir, entry.Name()))
			if err == nil {
				diagnostic += string(raw)
			}
		}
	}
	if !strings.Contains(diagnostic, "gate CAS не принят (код 75)") {
		t.Fatalf("нет записи об отказе gate: %s", diagnostic)
	}
	if rc, message := f.run(t, "gate", gateOptions(attempt, exact, winner)...); rc != 0 {
		t.Fatalf("дословный повтор решения: rc=%d %s", rc, message)
	}
	if again := f.assertGateCommit(t, attempt, before, winner); again != next {
		t.Fatal("дословный повтор записал второй переход")
	}
	t.Logf("gate rc=%d/%d, replay=0, head=%s", first, second, next.HeadEventHash)
}

func TestDecisionStale(t *testing.T) {
	f := newRouteFixture(t, false)
	f.expectStart(t, false)
	attempt := f.attempt(t)
	before, err := f.store.ReadStage(testTask, attempt)
	if err != nil {
		t.Fatal(err)
	}
	stale := fmt.Sprintf("%d:%s", before.Sequence-1, before.HeadEventHash)
	if rc, text := f.run(t, "gate", gateOptions(attempt, stale, "approved")...); rc != 75 {
		t.Fatalf("устаревший CAS rc=%d %s", rc, text)
	}
	if after, err := f.store.ReadStage(testTask, attempt); err != nil || after != before {
		t.Fatalf("устаревшее решение изменило cursor: %+v %v", after, err)
	}
	if f.projection(t)["GATE_ACCEPT"] != "waiting" {
		t.Fatal("устаревшее решение сняло ожидание")
	}
}

// TestDecisionPendingRuntimeMigration проверяет тот же CLI, что использует пакет macOS.
func TestDecisionPendingRuntimeMigration(t *testing.T) {
	if runtime.GOOS != "darwin" {
		t.Skip("перенос закрепления коротких решений используется на Darwin")
	}
	f := newRouteFixture(t, false)
	f.expectStart(t, false)
	attempt := f.attempt(t)
	before, err := f.store.ReadStage(testTask, attempt)
	if err != nil {
		t.Fatal(err)
	}
	root := filepath.Join(f.store.ControlDir, "runtime-migration-intents", "t"+testTask)
	if err := os.MkdirAll(root, 0700); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(root, attempt+".json")
	if err := os.WriteFile(file, []byte(`{"format":1}`), 0600); err != nil {
		t.Fatal(err)
	}
	exact := fmt.Sprintf("%d:%s", before.Sequence, before.HeadEventHash)
	args := gateOptions(attempt, exact, "approved")
	if rc, text := f.run(t, "gate", args...); rc != 75 ||
		!strings.Contains(text, "FACTORY_ERROR=factory_runtime_pin_migration_pending\n") {
		t.Fatalf("gate изменил допуск с незавершённой привязкой: rc=%d %s", rc, text)
	}
	if after, err := f.store.ReadStage(testTask, attempt); err != nil || after != before {
		t.Fatalf("отказ изменил cursor: %+v %v", after, err)
	}
	if err := os.Remove(file); err != nil {
		t.Fatal(err)
	}
	if rc, text := f.run(t, "gate", args...); rc != 0 {
		t.Fatalf("gate после завершения закрепления: rc=%d %s", rc, text)
	}
	f.assertGateCommit(t, attempt, before, "approved")
}

func TestDecisionPendingLegacyCleanupDarwin(t *testing.T) {
	if runtime.GOOS != "darwin" {
		t.Skip("квитанцию остановки прежнего рантайма читает Darwin")
	}
	f := newRouteFixture(t, false)
	f.expectStart(t, false)
	attempt := f.attempt(t)
	before, err := f.store.ReadStage(testTask, attempt)
	if err != nil {
		t.Fatal(err)
	}
	directory := filepath.Join(f.store.ControlDir, "transaction-finalization")
	if err := os.MkdirAll(directory, 0700); err != nil {
		t.Fatal(err)
	}
	receipt := filepath.Join(directory, "t"+testTask+".json")
	digest := strings.Repeat("a", 64)
	exact := fmt.Sprintf("%d:%s", before.Sequence, before.HeadEventHash)
	args := gateOptions(attempt, exact, "approved")
	for _, phase := range []string{"pending", "restored", "synced"} {
		f.write(t, receipt, fmt.Sprintf(`{"format":1,"task":%q,"attempt":%q,"txid":%q,"baseline":%q,"scope":%q,"phase":%q}`,
			testTask, attempt, "v2-"+strings.TrimPrefix(attempt, "a_")+"-s1", digest, digest, phase))
		if err := os.Chmod(receipt, 0600); err != nil {
			t.Fatal(err)
		}
		rc, text := f.run(t, "gate", args...)
		if phase == "synced" {
			if rc != 0 {
				t.Fatalf("закрытая очистка удержала gate: rc=%d %s", rc, text)
			}
			break
		}
		if rc != 75 || !strings.Contains(text, "FACTORY_ERROR=release_task_cleanup_required\n") {
			t.Fatalf("очистка %s: rc=%d %s", phase, rc, text)
		}
		if after, err := f.store.ReadStage(testTask, attempt); err != nil || after != before {
			t.Fatalf("отказ изменил cursor: %+v %v", after, err)
		}
	}
	f.assertGateCommit(t, attempt, before, "approved")
}

func TestDecisionBusyDarwin(t *testing.T) {
	if runtime.GOOS != "darwin" {
		t.Skip("короткая мутация Darwin использует код занятости сервера")
	}
	f := newRouteFixture(t, false)
	f.expectStart(t, false)
	attempt := f.attempt(t)
	before, err := f.store.ReadStage(testTask, attempt)
	if err != nil {
		t.Fatal(err)
	}
	root := filepath.Join(f.store.ControlDir, "protocol-v2")
	for _, file := range []string{filepath.Join(root, "orchestrators", "t"+testTask+".lock"),
		filepath.Join(root, "tasks", "t"+testTask)} {
		t.Run(filepath.Base(file), func(t *testing.T) {
			lock, err := os.Open(file)
			if err != nil {
				t.Fatal(err)
			}
			defer lock.Close()
			if err := host.TryProcessLock(lock); err != nil {
				t.Fatal(err)
			}
			exact := fmt.Sprintf("%d:%s", before.Sequence, before.HeadEventHash)
			if rc, text := f.run(t, "gate", gateOptions(attempt, exact, "approved")...); rc != 75 ||
				!strings.Contains(text, "FACTORY_ERROR=release_drain_busy\n") {
				t.Fatalf("занятый lock: rc=%d %s", rc, text)
			}
		})
		if after, err := f.store.ReadStage(testTask, attempt); err != nil || after != before {
			t.Fatalf("занятый lock изменил cursor: %+v %v", after, err)
		}
	}
}

func TestCheckPinnedAttemptDarwin(t *testing.T) {
	if runtime.GOOS != "darwin" {
		t.Skip("предпроверку закреплённой попытки вызывает сервер Darwin")
	}
	f := newRouteFixture(t, false)
	f.expectStart(t, false)
	attempt := f.attempt(t)
	before, err := f.store.ReadStage(testTask, attempt)
	if err != nil {
		t.Fatal(err)
	}
	if rc, text := f.run(t, "check", "--attempt", attempt); rc != 0 || !strings.Contains(text, "OK profile=demo-profile") {
		t.Fatalf("check закреплённой попытки: rc=%d %s", rc, text)
	}
	profile := filepath.Join(f.profile, "profile.sh")
	data, err := os.ReadFile(profile)
	if err != nil {
		t.Fatal(err)
	}
	f.write(t, profile, string(data)+"\nprofile_agent_control_darwin_v1() { printf 'should not run\\n'; }\n")
	if rc, text := f.run(t, "check", "--attempt", attempt); rc != 78 ||
		!strings.Contains(text, "FACTORY_ERROR=unsupported_macos_profile HOOK=agent_control\n") ||
		strings.Contains(text, "should not run") {
		t.Fatalf("check вызвал канал профиля или принял неподдерживаемый ABI: rc=%d %s", rc, text)
	}
	if after, err := f.store.ReadStage(testTask, attempt); err != nil || after != before {
		t.Fatalf("предпроверка изменила курсор: %+v %v", after, err)
	}
}

// Новая попытка сбрасывает витрину прошлого запуска. Повторный вход на проверку
// снимает актуальность отказа, при этом весь ход согласования остаётся в истории.
func TestGateDecisionReset(t *testing.T) {
	f := newRouteFixture(t, false)
	f.write(t, filepath.Join(f.store.StateDir, "t"+testTask+".pipeline"),
		"GATE_ACCEPT=approved\nACCEPTANCE_DECISION=approved\nACCEPTANCE_DECISION_COMMENT=old\n")
	f.expectStart(t, true)
	id := f.attempt(t)
	assertCleared := func(status string) {
		t.Helper()
		view := f.projection(t)
		if view["GATE_ACCEPT"] != status || view["ACCEPTANCE_DECISION"] != "pending" ||
			view["GATE_ACCEPT_COMMENT"] != "" || view["ACCEPTANCE_DECISION_COMMENT"] != "" {
			t.Fatalf("прежнее решение осталось в проекции: %+v", view)
		}
	}
	assertCleared("pending")
	if rc, out := f.run(t, "resume", "--attempt", id); rc != 0 {
		t.Fatalf("вход на ворота: rc=%d %s", rc, out)
	}
	assertCleared("waiting")
	before, err := f.store.ReadStage(testTask, id)
	if err != nil {
		t.Fatal(err)
	}
	if rc, out := f.run(t, "gate", gateOptions(id, gateExact(t, f, id), "rejected")...); rc != 0 {
		t.Fatalf("отказ на воротах: rc=%d %s", rc, out)
	}
	rejected := f.assertGateCommit(t, id, before, "rejected")
	_, err = f.store.ReadStageHistory(testTask, id, before.HeadEventHash)
	if !errors.Is(err, state.ErrConflict) {
		t.Fatalf("устаревший контекст принят: %v", err)
	}
	history, err := f.store.ReadStageHistory(testTask, id, rejected.HeadEventHash)
	want := state.GateDecision{Status: "rejected", Comment: "Сохранилось решение rejected"}
	if err != nil || history.Gates["gate_accept"] != want {
		t.Fatalf("нет отказа в контексте: %+v %v", history, err)
	}
	exact := fmt.Sprintf("%d:%s", rejected.Sequence, rejected.HeadEventHash)
	rc, out := f.run(t, "goto", "--attempt", id, "--node", "verify",
		"--expected-stage", exact, "--reason", state.EmptyHumanRewindReason)
	if rc != 0 {
		t.Fatalf("возврат на проверку: rc=%d %s", rc, out)
	}
	assertCleared("pending")
	rewound, err := f.store.ReadStageHistory(testTask, id, "")
	if err != nil || len(rewound.Gates) != 0 || !slices.Equal(history.Results, rewound.Results) {
		t.Fatalf("неверный сброс отказа: %+v %v", rewound, err)
	}
}

func gateOptions(attempt, expected, decision string) []string {
	return []string{"--attempt", attempt, "--node", "gate_accept", "--decision", decision,
		"--comment", "Сохранилось решение " + decision, "--commit-only", "--expected-stage", expected}
}

type gateWorker struct {
	command *exec.Cmd
	output  *bytes.Buffer
}

func startGateWriter(
	t *testing.T, f routeFixture, barrier *os.File, attempt, expected, decision string,
) gateWorker {
	t.Helper()
	cmd := exec.CommandContext(t.Context(), os.Args[0], "-test.run=^TestGateWorker$")
	cmd.Env = append(f.launchEnvironment(),
		"FACTORY_TEST_GATE_ROOT="+f.dir, "FACTORY_TEST_GATE_ATTEMPT="+attempt,
		"FACTORY_TEST_GATE_EXPECTED="+expected, "FACTORY_TEST_GATE_DECISION="+decision,
		"GORACE=atexit_sleep_ms=0")
	cmd.ExtraFiles = []*os.File{barrier}
	out := new(bytes.Buffer)
	cmd.Stderr = out
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	return gateWorker{cmd, out}
}

func (w gateWorker) wait(t *testing.T) int {
	t.Helper()
	err := w.command.Wait()
	var exit *exec.ExitError
	if errors.As(err, &exit) {
		return exit.ExitCode()
	}
	if err != nil {
		t.Fatal(err)
	}
	return 0
}

func (f routeFixture) assertGateCommit(
	t *testing.T, attempt string, before state.StageSnapshot, winner string,
) state.StageSnapshot {
	t.Helper()
	cursor, err := f.store.ReadStage(testTask, attempt)
	if err != nil || cursor.Sequence != before.Sequence+1 || cursor.State != "stopped" {
		t.Fatalf("единственный gate commit отсутствует: %+v %v", cursor, err)
	}
	projection := f.projection(t)
	if projection["GATE_ACCEPT"] != winner || projection["ACCEPTANCE_DECISION"] != winner ||
		projection["GATE_ACCEPT_COMMENT"] != "Сохранилось решение "+winner {
		t.Fatalf("проекция победителя не сохранена: %+v", projection)
	}
	return cursor
}
