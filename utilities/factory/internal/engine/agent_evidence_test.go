package engine_test

import (
	"bytes"
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"testing"
	"time"
)

// TestAgentProfileEvidence проверяет CLI от ранней проверки до журнала маршрута.
// Хук принимает или отклоняет сдачу конкретного запуска после state-only guard.
func TestAgentProfileEvidence(t *testing.T) {
	for _, tc := range []struct {
		name, outcome, hook, status string
	}{
		{"принятая сдача", "done", "return 0", "done"},
		{"отказ после done", "done", "return 1", "failed"},
		{"отказ после skipped", "skipped", "return 1", "failed"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := scoutFixture(t, "result=done")
			f.catalog = f.publishRoute(t, f.catalog, "Доказательства агента", "skip", "read-agent-terminal")
			configureAgentEvidence(t, f, tc.outcome, tc.hook)

			rc, output := f.start(t, false)
			if rc != 0 {
				t.Fatalf("старт rc=%d: %s", rc, output)
			}
			attempt := f.attempt(t)
			stage, err := f.store.ReadStage(testTask, attempt)
			if err != nil {
				t.Fatal(err)
			}
			projection := f.projection(t)
			if projection["PLAN"] != tc.status {
				t.Fatalf("PLAN=%q, ожидалось %q", projection["PLAN"], tc.status)
			}
			if tc.status == "done" && (stage.State != "paused" || stage.CurrentNode != "gate_accept") {
				t.Fatalf("ожидались ворота: %+v", stage)
			}
			if tc.status == "failed" {
				active, err := f.store.ReadAttempt(testTask, attempt)
				if err != nil || active.Terminal != "" {
					t.Fatalf("отказ хука не должен закрывать попытку: %q %v", active.Terminal, err)
				}
				assertEvidenceStopped(t, f, stage.Stop, projection)
				tail, err := f.store.ReadStageTail(testTask, attempt, stage.HeadEventHash)
				if err != nil {
					t.Fatal(err)
				}
				verdict, _ := tail.Data["verdict"].(map[string]any)
				if tail.Data["outcome"] != "failed" || verdict["owner"] != "human" {
					t.Fatalf("вердикт хоста: %v", tail.Data)
				}
				if rc, output := f.run(t, "goto", "--attempt", attempt, "--node", "plan",
					"--reason", "Исправить сдачу"); rc != 0 {
					t.Fatalf("ручной возврат после отказа невозможен: rc=%d %s", rc, output)
				}
			}
			contextPath, err := os.ReadFile(filepath.Join(f.dir, "evidence.context"))
			if err != nil {
				t.Fatal(err)
			}
			if _, err := os.Stat(string(contextPath)); !os.IsNotExist(err) {
				t.Fatalf("контекст остался после хука: %v", err)
			}
			active, err := f.store.ReadAttempt(testTask, attempt)
			if err != nil {
				t.Fatal(err)
			}
			revision := filepath.Join(
				active.RoutesDir, active.Profile, active.RouteID, "revisions", active.RouteHash,
			)
			f.readEqual(t, filepath.Join(f.dir, "evidence.route"), revision)
			f.expectCount(t, "runner", "1\n")
		})
	}
}

// TestResumeAfterEvidenceStop прерывает хук после успешной сдачи агента.
// Resume запускает тот же узел в новой эпохе с прежней головы маршрута.
func TestResumeAfterEvidenceStop(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("фикстура посылает штатный SIGTERM Linux")
	}
	f := scoutFixture(t, "result=done")
	f.catalog = f.publishRoute(t, f.catalog, "Отмена проверки доказательств", "skip", "read-agent")
	configureAgentEvidence(t, f, "done", `
if [[ ! -f "$FIXTURE_ROOT/evidence.release" ]]; then
  exec sleep 30
fi
return 0`)

	interruptEvidenceProcess(t, f)
	attempt := f.attempt(t)
	before, err := f.store.ReadStage(testTask, attempt)
	if err != nil || before.State != "ready" || before.CurrentNode != "plan" || before.Sequence != 0 {
		t.Fatalf("Stop сдвинул курсор: %+v %v", before, err)
	}
	projection := f.projection(t)
	if projection["STOPPED_SIGNAL"] != "1" {
		t.Fatal("Stop не подтверждён")
	}
	f.expectCount(t, "runner", "1\n")
	f.write(t, filepath.Join(f.dir, "evidence.release"), "")
	if err := os.Remove(filepath.Join(f.dir, "manifest.fixed")); err != nil {
		t.Fatal(err)
	}
	if rc, output := f.run(t, "resume", "--attempt", attempt); rc != 0 {
		t.Fatalf("resume rc=%d: %s", rc, output)
	}
	after, err := f.store.ReadStage(testTask, attempt)
	if err != nil || after.State != "paused" || after.CurrentNode != "gate_accept" {
		t.Fatalf("resume не дошёл до ворот: %+v %v", after, err)
	}
	f.expectCount(t, "runner", "1\n1\n")
	if projection["PLAN"] != "pending" || projection["PLAN_COMMENT"] != "" {
		t.Fatal("отменённая сдача осталась в проекции узла")
	}
	if projection["ACTIVE_EPOCH_PLAN"] == f.projection(t)["ACTIVE_EPOCH_PLAN"] {
		t.Fatal("resume не открыл новую эпоху агента")
	}
}

// interruptEvidenceProcess ждёт запуска хука после runner-а.
// Завершение тестового CLI с кодом 130 подтверждает штатную остановку.
func interruptEvidenceProcess(t *testing.T, f routeFixture) {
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
	t.Cleanup(func() {
		_ = cmd.Process.Kill()
	})
	for {
		if info, err := os.Stat(filepath.Join(f.dir, "evidence.context")); err == nil && info.Size() > 0 {
			break
		}
		if ctx.Err() != nil {
			_ = cmd.Wait()
			t.Fatalf("хук не запустился: %s", output.String())
		}
		time.Sleep(20 * time.Millisecond)
	}
	if err := cmd.Process.Signal(syscall.SIGTERM); err != nil {
		t.Fatal(err)
	}
	var exited *exec.ExitError
	if err := cmd.Wait(); !errors.As(err, &exited) || exited.ExitCode() != 130 {
		t.Fatalf("Stop: %v: %s", err, output.String())
	}
}

// configureAgentEvidence связывает событие сдачи с аргументами хука.
// Первая сдача отклоняется ранней проверкой, вторая проходит в том же запуске.
func configureAgentEvidence(t *testing.T, f routeFixture, outcome, hook string) {
	t.Helper()
	profile := filepath.Join(f.profile, "profile.sh")
	raw, err := os.ReadFile(profile)
	if err != nil {
		t.Fatal(err)
	}
	f.write(t, profile, string(raw)+`
profile_stage_result_check() {
  [[ "$1:$2" == '7101:PLAN' ]] || return 91
  printf '%s\n' "$FIXTURE_ROOT/проверка сдачи"
}
profile_route_node_evidence_check() {
  [[ "$#" == 7 && "$1:$2:$3:$4:$5" == '7101:command:plan:PLAN:`+outcome+`' ]] || return 92
  [[ "$6" == "$(cat "$FIXTURE_ROOT/run.id")" && -r "$7" ]] || return 93
  [[ "$ROUTE_V2_ATTEMPT_DIR" == "$FIXTURE_ROOT/control/protocol-v2/tasks/t7101/attempts/"a_* ]] || return 94
  [[ -f "$ROUTE_V2_ATTEMPT_DIR/artifacts/ticket.json" ]] || return 95
  local revision="$ROUTE_V2_ROUTES_DIR/$ROUTE_V2_PROFILE/$2/revisions/$ROUTE_V2_ROUTE_HASH"
  [[ -f "$revision/route.json" && -r "$revision/prompts/$3.base.md" ]] || return 96
  printf '%s' "$revision" >"$FIXTURE_ROOT/evidence.route"
  printf '%s' "$7" >"$FIXTURE_ROOT/evidence.context"
  printf 'промежуточная строка\n'
  printf 'manifest: лишний тест\n\n' >&2
  `+hook+`
}
`)
	checker := filepath.Join(f.dir, "проверка сдачи")
	f.write(t, checker, `#!/bin/bash
[[ "$1:$2:$3" == '7101:PLAN:`+outcome+`' ]] || exit 92
if [[ ! -f "$(dirname -- "$0")/manifest.fixed" ]]; then
  printf 'исправь manifest\n' >&2
  exit 1
fi
`)
	cli := filepath.Join(f.dir, "codex")
	f.write(t, cli, `#!/usr/bin/env bash
set -euo pipefail
if [[ ${1:-} == --version ]]; then
  printf '%s\n' 'codex-cli 0.106.0'
  exit 0
fi
dir=$(dirname -- "$0")
cat >/dev/null
printf '1\n' >>"$dir/runner.count"
printf '%s' "$FACTORY_RUN_ID" >"$dir/run.id"
[[ "$FACTORY_STAGE_RESULT_CHECK" == "$dir/проверка сдачи" ]]
args=(--task "$FACTORY_RUN_TASK" --stage "$FACTORY_RUN_STAGE" --run-id "$FACTORY_RUN_ID" --epoch "$FACTORY_RUN_EPOCH")
if "$FACTORY_STATUS_BIN" stage-result "${args[@]}" `+outcome+` "Первая сдача" 2>"$dir/preflight.log"; then exit 93; fi
if ! grep -q 'исправь manifest' "$dir/preflight.log"; then exit 94; fi
touch "$dir/manifest.fixed"
"$FACTORY_STATUS_BIN" stage-result "${args[@]}" `+outcome+` "Отчёт агента"
`)
	for _, path := range []string{checker, cli} {
		if err := os.Chmod(path, 0700); err != nil {
			t.Fatal(err)
		}
	}
}

// assertEvidenceStopped сверяет курсор, пользовательскую проекцию и журнал.
// Последняя строка хука заменяет отчёт агента при отказе.
func assertEvidenceStopped(t *testing.T, f routeFixture, stop string, projection map[string]string) {
	t.Helper()
	if stop != "human" || projection["PLAN_COMMENT"] != "manifest: лишний тест" ||
		projection["STALLED_HUMAN"] != "1" {
		t.Fatalf("stop=%q, проекция=%+v", stop, projection)
	}
	log, err := os.ReadFile(filepath.Join(f.store.StateDir, "logs", "t"+testTask+".stages.log"))
	if err != nil {
		t.Fatal(err)
	}
	want := " [t" + testTask + "] route: PLAN: маршрут остановлен: human — " +
		"сторож отверг сдачу — manifest: лишний тест\n"
	if strings.Count(string(log), want) != 1 {
		t.Fatalf("ожидалась одна строка с причиной отказа: %s", log)
	}
}
