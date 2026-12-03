package engine_test

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"

	"grigdesk.local/tools/utilities/factory/internal/state"
)

// TestRunnerHandoffAfterCommittedCommand меняет будущий узел во время выполнения команды.
// Проверяет сохранение результата и два продолжения с тем же курсором: устаревшее и точное.
func TestRunnerHandoffAfterCommittedCommand(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("запуск локального исполнителя проверяется на Linux")
	}
	f := scoutFixture(t, "result=done")
	f.catalog = f.publishRoute(t, f.catalog, "Смена исполнителя", "skip", "read-agent-after-command")
	configureClosedAgent(t, f, "process_exit")
	f.write(t, filepath.Join(f.dir, "runner.count"), "1\n")
	f.waitInVerify(t)
	f.extraEnv = append(f.extraEnv, "FACTORY_RUNNER_ACCESS_SCOPE=detached:codex",
		"GRIGDESK_KIMI_BIN="+filepath.Join(f.dir, "codex"))

	id := f.changeRunnerDuringVerify(t)

	before, err := f.store.ReadStage(testTask, id)
	if err != nil || before.Sequence != 1 || before.CurrentNode != "plan" || before.State != "ready" {
		t.Fatalf("курсор перехода: %+v, %v", before, err)
	}
	handoffPath := filepath.Join(f.store.ControlDir, "runner-handoffs", "t"+testTask+".json")
	raw, err := os.ReadFile(handoffPath)
	if err != nil {
		t.Fatal(err)
	}
	var handoff map[string]any
	if err := json.Unmarshal(raw, &handoff); err != nil || handoff["head"] != before.HeadEventHash ||
		handoff["provider"] != "kimi" || handoff["attempt"] != id || handoff["stage"] != "PLAN" {
		t.Fatalf("запрос продолжения: %s (%v)", raw, err)
	}
	f.expectCount(t, "command", "1\n")
	f.expectCount(t, "runner", "1\n")
	f.extraEnv = append(f.extraEnv, "FACTORY_RUNNER_ACCESS_SCOPE=detached:codex,kimi")
	resume := []string{"--attempt", id}

	baseEnv := f.extraEnv
	f.extraEnv = append(slices.Clone(baseEnv), "FACTORY_RUNNER_HANDOFF_HEAD="+strings.Repeat("0", 64))
	if rc, out := f.run(t, "resume", resume...); rc != 75 || !strings.Contains(out, "переход к новому") {
		t.Fatalf("устаревший запрос не отклонён: %d %s", rc, out)
	}

	kimiHome := filepath.Join(f.dir, ".kimi-code")
	if err := os.Mkdir(kimiHome, 0700); err != nil {
		t.Fatal(err)
	}
	f.write(t, filepath.Join(kimiHome, "config.toml"), "[thinking]\neffort = \"high\"\n")
	f.extraEnv = append(baseEnv, "FACTORY_RUNNER_HANDOFF_HEAD="+before.HeadEventHash)
	if rc, out := f.run(t, "resume", resume...); rc != 0 {
		t.Fatalf("продолжение с Kimi: %d %s", rc, out)
	}
	f.expectCount(t, "command", "1\n")
	f.expectCount(t, "runner", "1\n1\n")
	after, err := f.store.ReadStage(testTask, id)
	if err != nil || after.CurrentNode != "gate_accept" || f.projection(t)["RUNNER_ACTUAL_PLAN"] != "kimi" {
		t.Fatalf("курсор после смены: %+v %v", after, err)
	}
}

// waitInVerify оставляет команду активной до сохранения настройки будущего узла.
// Счётчик команды записывается штатной фикстурой перед барьером.
func (f routeFixture) waitInVerify(t *testing.T) {
	t.Helper()
	profile := filepath.Join(f.profile, "profile.sh")
	body, err := os.ReadFile(profile)
	if err != nil {
		t.Fatal(err)
	}
	const anchor = ">>\"$FIXTURE_ROOT/command.count\"\n"
	f.write(t, profile, strings.Replace(string(body), anchor, anchor+
		"  while [[ ! -f \"$FIXTURE_ROOT/verify.release\" ]]; do sleep 0.05; done\n", 1))
}

// changeRunnerDuringVerify проходит production save с ревизией точной попытки.
// После снятия барьера ожидается один выход оркестратора без вызова следующего узла.
func (f routeFixture) changeRunnerDuringVerify(t *testing.T) string {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	cmd := f.factoryCommand(ctx, "start", "--route", "command",
		"--ticket-json", filepath.Join(f.dir, "ticket.json"), "--expected-catalog-hash", f.catalog)
	var output bytes.Buffer
	cmd.Stdout, cmd.Stderr = &output, &output
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	for {
		info, _ := os.Stat(filepath.Join(f.dir, "command.count"))
		if info != nil && info.Size() > 0 {
			break
		}
		select {
		case err := <-done:
			t.Fatalf("команда не стартовала: %v %s", err, output.String())
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		case <-time.After(20 * time.Millisecond):
		}
	}
	id := f.attempt(t)
	attempt, err := f.store.ReadAttempt(testTask, id)
	if err != nil {
		t.Fatal(err)
	}
	identity := state.StageRunnerIdentity{
		Task: testTask, Profile: attempt.Profile, Attempt: id, Node: "plan", Stage: "PLAN",
	}
	scope, _ := f.store.ReadStageMetadataScope(attempt)
	receipt := state.StageRunnerReceipt{
		RequestID: "runner-handoff", PayloadHash: strings.Repeat("a", 64), State: "saved",
	}
	selection := state.StageRunnerSelection{Primary: "kimi", ParametersFor: "kimi"}
	if _, err := f.store.SaveStageRunnerSettings(identity, 0, nil, selection,
		receipt, nil, func() error { return nil }, scope.Fingerprint()); err != nil {
		t.Fatal(err)
	}
	f.write(t, filepath.Join(f.dir, "verify.release"), "")
	if err := <-done; err != nil {
		t.Fatalf("ожидался штатный запрос продолжения: %v %s", err, output.String())
	}
	return id
}
