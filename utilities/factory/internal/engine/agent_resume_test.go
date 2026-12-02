package engine_test

import (
	"bytes"
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"testing"
	"time"

	"grigdesk.local/tools/utilities/factory/internal/state"
)

// TestResumeClosedAgent проверяет настоящий CLI и хостовый запуск провайдера.
// Успешное продолжение использует прежний курсор, вручную менять его не требуется.
func TestResumeClosedAgent(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("фикстура использует Linux-сигнал и дерево процессов")
	}
	for _, reason := range []string{"process_exit", "signal", "workspace_change", "runner_idle_timeout"} {
		t.Run(reason, func(t *testing.T) {
			f := scoutFixture(t, "result=done")
			f.catalog = f.publishRoute(t, f.catalog, "Повтор агента", "skip", "read-agent")
			configureClosedAgent(t, f, reason)
			if reason == "runner_idle_timeout" {
				f.extraEnv = append(f.extraEnv,
					`GRIGDESK_FACTORY_AGENT_TIMEOUTS={"planning":{"idle":"650ms","ceiling":null}}`)
			}
			if reason == "signal" {
				interruptAgentProcess(t, f)
			} else if rc, out := f.start(t, false); rc != 75 || strings.Contains(out, "lifecycle:") {
				t.Fatalf("отказ запуска rc=%d: %s", rc, out)
			}
			id := f.attempt(t)
			events, err := f.store.ReadLifecycle(testTask, id)
			if err != nil {
				t.Fatal(err)
			}
			closed := false
			var reasonHash any
			for _, event := range events {
				if event.Data["kind"] == "node_execution_finished" {
					details := event.Data["details"].(map[string]any)
					closed = details["reasonCode"] == reason && details["productOutcomeSource"] == "none"
					reasonHash = details["reasonTextSha256"]
				}
			}
			if reason == "runner_idle_timeout" {
				assertIdleTimeoutStop(t, f, reasonHash)
			}
			rc, output := f.run(t, "resume", "--attempt", id)
			if reason == "workspace_change" {
				if closed || rc != 75 || !strings.Contains(output, "исход предыдущего запуска не подтверждён") {
					t.Fatalf("снята защита workspace: closed=%v rc=%d %s", closed, rc, output)
				}
				f.expectCount(t, "runner", "1\n")
				return
			}
			if !closed || rc != 0 {
				t.Fatalf("исход=%s подтверждён=%v, resume rc=%d: %s", reason, closed, rc, output)
			}
			f.expectCount(t, "runner", "1\n1\n")
			stage, err := f.store.ReadStage(testTask, id)
			if err != nil || stage.CurrentNode != "gate_accept" || stage.State != "paused" {
				t.Fatalf("ожидались ворота после плана: %+v %v", stage, err)
			}
		})
	}
}

// TestResumeAfterAgentControlFailure проверяет закрытие визита до старта провайдера.
// Неподтверждённое закрытие сохраняет блокировку, даже если профиль уже исправлен.
func TestResumeAfterAgentControlFailure(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("Linux использует профильный канал")
	}
	for _, safe := range []bool{true, false} {
		t.Run(fmt.Sprint(safe), func(t *testing.T) {
			f := scoutFixture(t, "result=done")
			f.catalog = f.publishRoute(t, f.catalog, "Профильный канал", "skip", "read-agent")
			configureClosedAgent(t, f, "process_exit")
			// Провайдер фикстуры со второго вызова сдаёт done. Начальный счётчик
			// позволяет доказать, что при сбое подготовки его не вызывали.
			f.write(t, filepath.Join(f.dir, "runner.count"), "1\n")
			profile := filepath.Join(f.profile, "profile.sh")
			base, err := os.ReadFile(profile)
			if err != nil {
				t.Fatal(err)
			}
			badHook := `
profile_agent_control_start() { PROFILE_AGENT_CONTROL_DIR=/dev/null; }
profile_agent_control_stop() { return 78; }
`
			if safe {
				badHook = `
profile_agent_control_start() { printf 'фикстура отказа запуска\n' >&2; return 78; }
profile_agent_control_stop() { return 0; }
`
			}
			f.write(t, profile, string(base)+badHook)
			if rc, out := f.start(t, false); rc != 75 || !strings.Contains(out, "профильный канал этапа") {
				t.Fatalf("ранний отказ хука: rc=%d: %s", rc, out)
			}
			f.expectCount(t, "runner", "1\n")
			id := f.attempt(t)
			before, err := f.store.ReadStage(testTask, id)
			if err != nil || before.CurrentNode != "plan" {
				t.Fatalf("курсор после раннего отказа: %+v %v", before, err)
			}
			log, err := os.ReadFile(filepath.Join(f.store.StateDir, "logs", "t"+testTask+".stages.log"))
			if err != nil {
				t.Fatal(err)
			}
			marker := "PLAN: runner_control_unconfirmed"
			if safe {
				marker = "PLAN: runner_control_start_failed"
			}
			if !strings.Contains(string(log), marker) {
				t.Fatalf("в журнале нет %q: %s", marker, log)
			}

			f.write(t, profile, string(base))
			rc, out := f.run(t, "resume", "--attempt", id)
			if !safe {
				if rc != 75 || !strings.Contains(out, "исход предыдущего запуска не подтверждён") {
					t.Fatalf("неподтверждённый визит пропущен: rc=%d: %s", rc, out)
				}
				f.expectCount(t, "runner", "1\n")
				return
			}
			if rc != 0 {
				t.Fatalf("продолжение прежней попытки: rc=%d: %s", rc, out)
			}
			f.expectCount(t, "runner", "1\n1\n")
			after, err := f.store.ReadStage(testTask, id)
			if err != nil || after.CurrentNode != "gate_accept" || after.State != "paused" {
				t.Fatalf("курсор после запуска: %+v %v", after, err)
			}
		})
	}
}

// assertIdleTimeoutStop сверяет квитанцию lifecycle с причиной в журнале этапов.
// Реестр должен оставить тот же узел человеку после ровно одного запуска.
func assertIdleTimeoutStop(t *testing.T, f routeFixture, hash any) {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(f.store.StateDir, "logs", "t"+testTask+".stages.log"))
	if err != nil {
		t.Fatal(err)
	}
	_, line, found := strings.Cut(string(data), "PLAN: runner_idle_timeout — ")
	reason, _, _ := strings.Cut(line, "\n")
	if !found || !strings.HasPrefix(reason, "простой ") || !strings.HasSuffix(reason, " без событий") ||
		hash != fmt.Sprintf("%x", sha256.Sum256([]byte(reason))) {
		t.Fatalf("нет измеренного простоя в журнале и lifecycle: %s", data)
	}
	if f.projection(t)["STALLED_HUMAN"] != "1" {
		t.Fatal("таймаут не остановил прогон для человека")
	}
	f.expectCount(t, "runner", "1\n")
	t.Logf("Журнал и lifecycle совпали: PLAN, runner_idle_timeout, %s", reason)
}

// TestTimeoutCeilingAfterStageResult подтверждает остановку после записи терминала.
// Движок фиксирует таймаут и держит курсор, чтобы повтор не перезаписал принятый результат.
func TestTimeoutCeilingAfterStageResult(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("фикстура проверяет подтверждение Linux-сессии")
	}
	f := scoutFixture(t, "result=done")
	f.catalog = f.publishRoute(t, f.catalog, "Агент с общим потолком", "skip", "read-agent")
	f.extraEnv = append(f.extraEnv,
		`GRIGDESK_FACTORY_AGENT_TIMEOUTS={"planning":{"idle":"10s","ceiling":"2s"}}`,
		"GRIGDESK_KIMI_BIN="+filepath.Join(f.dir, "codex"))
	// Kimi пишет stage-result напрямую, тогда как Codex сдаёт заявку в очередь хоста.
	f.write(t, filepath.Join(f.profile, "runners.env"), "RUNNERS_SCHEMA=1\nCONFIG_REVISION=1\n"+
		"RUNNERS_COVERAGE=required\nPROJECT_RUNNER_PRIMARY=kimi\nPROJECT_RUNNER_FAILOVER=\n")
	kimiHome := filepath.Join(f.dir, ".kimi-code")
	if err := os.Mkdir(kimiHome, 0700); err != nil {
		t.Fatal(err)
	}
	f.write(t, filepath.Join(kimiHome, "config.toml"), "[thinking]\neffort = \"high\"\n")
	configureClosedAgent(t, f, "runner_timeout_ceiling")

	rc, output := f.start(t, false)
	if rc != 75 || !strings.Contains(output, "достигнут общий потолок времени 2 с") {
		t.Fatalf("потолок rc=%d: %s", rc, output)
	}
	id := f.attempt(t)
	events, err := f.store.ReadLifecycle(testTask, id)
	if err != nil {
		t.Fatal(err)
	}
	closed := false
	for _, event := range events {
		if event.Data["kind"] == "node_execution_finished" {
			details := event.Data["details"].(map[string]any)
			closed = details["reasonCode"] == "runner_timeout_ceiling" && details["productOutcome"] == "done"
		}
	}
	if !closed || f.projection(t)["STALLED_HUMAN"] != "1" {
		t.Fatalf("остановка с принятым stage-result: closed=%t", closed)
	}
	rc, output = f.run(t, "resume", "--attempt", id)
	if rc != 75 || !strings.Contains(output, "результат предыдущего запуска уже записан") {
		t.Fatalf("resume rc=%d: %s", rc, output)
	}
	f.expectCount(t, "runner", "1\n")
}

// configureClosedAgent завершает первый вызов, а во втором возвращает готовый план.
// Модель заменена локальным CLI, чтобы проверить переходы независимо от провайдера.
func configureClosedAgent(t *testing.T, f routeFixture, reason string) {
	t.Helper()
	action := "exit 1"
	switch reason {
	case "signal":
		action = "exec sleep 30"
	case "runner_idle_timeout":
		action = `printf '%s\n' '{"type":"item.completed"}'; exec sleep 30`
	case "runner_timeout_ceiling":
		action = `"$FACTORY_STATUS_BIN" stage-result --task "$FACTORY_RUN_TASK" \
  --stage "$FACTORY_RUN_STAGE" --run-id "$FACTORY_RUN_ID" --epoch "$FACTORY_RUN_EPOCH" done
  while :; do printf '%s\n' '{"type":"item.completed"}'; sleep 0.1; done`
	case "workspace_change":
		action = "printf 'изменено\n' >\"" + filepath.Join(f.checkout, "scope.txt") + "\"; exit 1"
	}
	path := filepath.Join(f.dir, "codex")
	f.write(t, path, `#!/usr/bin/env bash
set -euo pipefail
if [[ ${1:-} == --version ]]; then
  printf '%s\n' 'codex-cli 0.106.0'
  exit 0
fi
dir=$(dirname -- "$0")
cat >/dev/null
if [[ ! -s "$dir/runner.count" ]]; then
  printf '1\n' >>"$dir/runner.count"
  `+action+`
fi
printf '1\n' >>"$dir/runner.count"
"$FACTORY_STATUS_BIN" stage-result --task "$FACTORY_RUN_TASK" \
  --stage "$FACTORY_RUN_STAGE" --run-id "$FACTORY_RUN_ID" --epoch "$FACTORY_RUN_EPOCH" done
`)
	if err := os.Chmod(path, 0700); err != nil {
		t.Fatal(err)
	}
}

// interruptAgentProcess ждёт запуска провайдера и посылает штатный сигнал остановки.
// Контрольная точка берётся из файла фикстуры, поэтому сигнал попадает в работающий узел.
func interruptAgentProcess(t *testing.T, f routeFixture) {
	t.Helper()
	cmd := f.factoryCommand(t.Context(), "start", "--route", "command",
		"--ticket-json", filepath.Join(f.dir, "ticket.json"), "--expected-catalog-hash", f.catalog)
	var output bytes.Buffer
	cmd.Stdout, cmd.Stderr = &output, &output
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = cmd.Process.Kill()
	})
	deadline := time.Now().Add(12 * time.Second)
	for {
		stat, err := os.Stat(filepath.Join(f.dir, "runner.count"))
		if err == nil && stat.Size() > 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("исполнитель этапа не запустился")
		}
		time.Sleep(20 * time.Millisecond)
	}
	checkSettingsWhileAgentRuns(t, f)
	if err := cmd.Process.Signal(syscall.SIGTERM); err != nil {
		t.Fatal(err)
	}
	err := cmd.Wait()
	var exited *exec.ExitError
	if !errors.As(err, &exited) || exited.ExitCode() != 130 {
		t.Fatalf("остановка: %v %s", err, output.String())
	}
}

// checkSettingsWhileAgentRuns проверяет независимость будущего этапа от работающего.
// Сохранение без актуального run для самого работающего PLAN по-прежнему конфликтует.
func checkSettingsWhileAgentRuns(t *testing.T, f routeFixture) {
	t.Helper()
	id := state.StageRunnerIdentity{
		Task: testTask, Profile: "demo-profile", Attempt: f.attempt(t), Node: "plan", Stage: "PLAN",
	}
	actual, err := f.store.ReadStageRunnerActual(id)
	if err != nil || actual == nil {
		t.Fatalf("нет живого PLAN: %+v %v", actual, err)
	}
	projection := f.projection(t)
	if projection["RUNNER_ACTUAL_PLAN"] != actual.Provider || projection["MODEL_ACTUAL_PLAN"] != actual.Model {
		t.Fatalf("фактический исполнитель отсутствует в графе: %+v", projection)
	}
	selection := state.StageRunnerSelection{Primary: "codex", ParametersFor: "codex"}
	receipt := state.StageRunnerReceipt{
		RequestID: "2ace21bb-166f-40dd-9192-59d378807fde", PayloadHash: strings.Repeat("a", 64), State: "saved",
	}
	attempt, err := f.store.ReadAttempt(testTask, id.Attempt)
	if err != nil {
		t.Fatal(err)
	}
	scope, _ := f.store.ReadStageMetadataScope(attempt)
	fingerprint := scope.Fingerprint()
	validate := func() error { return nil }
	_, err = f.store.SaveStageRunnerSettings(id, 0, nil, selection, receipt, nil, validate, fingerprint)
	if !errors.Is(err, state.ErrConflict) || !strings.Contains(err.Error(), "identity_conflict") {
		t.Fatalf("снимок работающего этапа принят без run: %v", err)
	}
	id.Node, id.Stage = "skeptic", "SKEPTIC"
	saved, err := f.store.SaveStageRunnerSettings(id, 0, nil, selection, receipt, nil, validate, fingerprint)
	if err != nil || saved.Revision != 1 || saved.Selection.Primary != "codex" {
		t.Fatalf("сохранение будущего узла во время PLAN: %+v %v", saved, err)
	}
}
