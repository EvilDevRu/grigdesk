package engine_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// TestDiagnosisPreflight проходит штатный запуск агента с проверкой данных на хосте.
// Исполнитель получает и доступные возможности, и результат проверки текущего стенда.
func TestDiagnosisPreflight(t *testing.T) {
	for _, forged := range []bool{false, true} {
		f := scoutFixture(t, "result=done")
		f.catalog = f.publishRoute(t, f.catalog, "Проверка данных", "skip", "diagnosis-check")
		profile := filepath.Join(f.profile, "profile.sh")
		raw, err := os.ReadFile(profile)
		if err != nil {
			t.Fatal(err)
		}
		f.write(t, profile, string(raw)+`
profile_route_stage_tests() {
  [[ "$2:$3:$4:$6" == 'command:diagnose:DIAGNOSE:stand-data' ]] || return 92
  if [[ "$5" == describe ]]; then
    printf 'stand-data\tПроверка данных\n'
    return
  fi
  [[ "$5" == run && -f "$7" ]] || return 93
  echo '{"schema":1,"outcome":"done","comment":"fixture-ready","failureOwner":null,"findings":[]}'
}
`)
		if forged {
			f.write(t, filepath.Join(f.dir, "forge"), "yes")
		}
		f.write(t, filepath.Join(f.dir, "codex"), `#!/usr/bin/env bash
set -euo pipefail
if [[ ${1:-} == --version ]]; then
  echo 'codex-cli 0.106.0'
  exit 0
fi
dir=$(dirname -- "$0")
cat > "$dir/diag.prompt"
grep -q 'DIAGNOSE/profile-tests' "$dir/diag.prompt"
grep -q 'artifacts.diagnosis' "$dir/diag.prompt"
grep -q 'fixture-ready' "$dir/diag.prompt"
args=(--task "$FACTORY_RUN_TASK" --stage "$FACTORY_RUN_STAGE"
  --run-id "$FACTORY_RUN_ID" --epoch "$FACTORY_RUN_EPOCH")
doc="$STATE_DIR/t7101.diag.md"
echo '<!-- grigdesk-check: DIAGNOSE request-log -->' > "$doc"
if "$FACTORY_STATUS_BIN" stage-result "${args[@]}" done 2>"$dir/error"; then exit 91; fi
grep -q 'диагноз.*DIAGNOSE.*request-log' "$dir/error"
if [[ -f "$dir/forge" ]]; then
  unset FACTORY_PLAN_CHECKS
else
  echo '<!-- grigdesk-check: DIAGNOSE profile-tests -->' > "$doc"
fi
"$FACTORY_STATUS_BIN" stage-result "${args[@]}" done "Диагноз"
`)
		f.expectStart(t, false)
		if !forged {
			cursor, err := f.store.ReadStage(testTask, f.attempt(t))
			if err != nil || cursor.CurrentNode != "gate_accept" || cursor.State != "paused" {
				t.Fatalf("диагностика не дошла до приёмки: %+v %v", cursor, err)
			}
			continue
		}
		projection := f.projection(t)
		comment := projection["DIAGNOSE_COMMENT"]
		if projection["DIAGNOSE"] != "failed" || !strings.Contains(comment, "request-log") {
			t.Fatalf("хост не проверил диагноз: %+v", projection)
		}
	}
}

// TestPlanToAudit проходит штатный CLI, план, независимую критику и аудит с подставным провайдером.
// Повтор разрешён только после успешной сдачи плана и имеет приоритет над ложным done.
func TestPlanToAudit(t *testing.T) {
	for _, outcome := range []string{"done", "failed", "skipped", "bad-plan", "dirty"} {
		t.Run(outcome, func(t *testing.T) {
			f := scoutFixture(t, "result=done")
			f.catalog = f.publishRoute(t, f.catalog, "Проверка плана", "skip", "plan-audit")
			f.configureAudit(t, outcome)
			rc, output := f.start(t, false)
			if outcome == "dirty" {
				if rc != 75 || !strings.Contains(output, "workspace guard") {
					t.Fatalf("изменение дерева: rc=%d %s", rc, output)
				}
				if rc, msg := f.run(t, "resume", "--attempt", f.attempt(t)); rc != 75 ||
					!strings.Contains(msg, "исход предыдущего запуска") {
					t.Fatalf("повтор при неподтверждённом исходе: rc=%d %s", rc, msg)
				}
				f.expectCount(t, "suite", "1\n")
				f.expectCount(t, "runner", "PLAN\nSKEPTIC\n")
				return
			}
			if rc != 0 {
				t.Fatalf("старт: rc=%d %s", rc, output)
			}
			projection := f.projection(t)
			if outcome == "bad-plan" {
				f.expectCount(t, "runner", "PLAN\n")
				f.expectCount(t, "suite", "")
				if projection["PLAN"] != "failed" || !strings.Contains(projection["PLAN_COMMENT"], "browser") {
					t.Fatalf("подмена предпроверки: %+v", projection)
				}
				return
			}
			f.expectCount(t, "runner", "PLAN\nSKEPTIC\nAUDIT\n")
			f.expectCount(t, "suite", "1\n")
			if !strings.Contains(projection["AUDIT_COMMENT"], "local-tests — "+outcome) {
				t.Fatalf("нет результата независимых тестов: %+v", projection)
			}
			attempt := f.attempt(t)
			cursor, err := f.store.ReadStage(testTask, attempt)
			if err != nil {
				t.Fatal(err)
			}
			if outcome == "failed" {
				tail, err := f.store.ReadStageTail(testTask, attempt, cursor.HeadEventHash)
				verdict, _ := tail.Data["verdict"].(map[string]any)
				if err != nil || tail.Data["outcome"] != "failed" || verdict["owner"] != "build" {
					t.Fatalf("потерян вердикт тестов: %+v %v", tail, err)
				}
			} else if cursor.CurrentNode != "gate_accept" || cursor.State != "paused" {
				t.Fatalf("нет перехода к приёмке: %+v %v", cursor, projection)
			}
		})
	}
}

// configureAudit объявляет набор в доверенном профиле, отдельно от prompt и документа.
// Агент намеренно сдаёт невыполнимую проверку и исправляет её по ответу stage-result.
func (f routeFixture) configureAudit(t *testing.T, outcome string) {
	t.Helper()
	profile := filepath.Join(f.profile, "profile.sh")
	raw, err := os.ReadFile(profile)
	if err != nil {
		t.Fatal(err)
	}
	f.write(t, filepath.Join(f.dir, "suite.count"), "")
	f.write(t, filepath.Join(f.dir, "outcome"), outcome)
	f.write(t, profile, string(raw)+`
profile_route_audit_tests() {
  [[ "$1:$2:$3:$4" == '7101:command:audit:AUDIT' ]] || return 92
  if [[ "$5" == describe ]]; then
    printf 'local-tests\tСерверные тесты из снимка\n'
    return
  fi
  [[ "$5:$6" == run:local-tests && -r "$7" ]] || return 93
  [[ -f "$ROUTE_V2_ATTEMPT_DIR/artifacts/ticket.json" ]] || return 94
  printf '1\n' >>"$FIXTURE_ROOT/suite.count"
  outcome=$(cat "$FIXTURE_ROOT/outcome")
  if [[ "$outcome" == failed ]]; then
    printf '%s%s\n' '{"schema":1,"outcome":"failed","comment":"red","failureOwner":"build",' \
      '"findings":[{"id":"red","summary":"red"}]}'
    return
  fi
  if [[ "$outcome" == dirty ]]; then
    echo x > "$FIXTURE_CHECKOUT/unexpected"
    outcome=done
  fi
  printf '{"schema":1,"outcome":"%s","comment":"fixture","failureOwner":null,"findings":[]}\n' "$outcome"
}
`)
	f.write(t, filepath.Join(f.dir, "codex"), `#!/usr/bin/env bash
set -euo pipefail
if [[ ${1:-} == --version ]]; then
  printf '%s\n' 'codex-cli 0.106.0'
  exit 0
fi
dir=$(dirname -- "$0")
cat > "$dir/$FACTORY_RUN_STAGE.prompt"
printf '%s\n' "$FACTORY_RUN_STAGE" >> "$dir/runner.count"
args=(--task "$FACTORY_RUN_TASK" --stage "$FACTORY_RUN_STAGE"
  --run-id "$FACTORY_RUN_ID" --epoch "$FACTORY_RUN_EPOCH")
if [[ "$FACTORY_RUN_STAGE" == PLAN ]]; then
  grep -q 'AUDIT/audit-tests' "$dir/PLAN.prompt"
  grep -q 'Серверные тесты из снимка' "$dir/PLAN.prompt"
  [[ ! -s "$dir/suite.count" ]]
  plan="$STATE_DIR/t7101.plan.md"
  echo '<!-- grigdesk-check: AUDIT browser -->' > "$plan"
  if "$FACTORY_STATUS_BIN" stage-result "${args[@]}" done 2>"$dir/error"; then exit 91; fi
  grep -q 'AUDIT.*browser' "$dir/error"
  if [[ $(cat "$dir/outcome") == bad-plan ]]; then
    unset FACTORY_PLAN_CHECKS
  else
    echo '<!-- grigdesk-check: AUDIT audit-tests -->' > "$plan"
  fi
elif [[ "$FACTORY_RUN_STAGE" == SKEPTIC ]]; then
  grep -q 'AUDIT/audit-tests' "$dir/SKEPTIC.prompt"
  grep -q 'Сверь пометки автора' "$dir/SKEPTIC.prompt"
  [[ ! -s "$dir/suite.count" ]]
  grep -q 'AUDIT audit-tests' "$STATE_DIR/t7101.plan.md"
else
  [[ -z "${FACTORY_PLAN_CHECKS:-}" ]]
  grep -q 'AUDIT local-tests' "$dir/AUDIT.prompt"
  [[ -s "$dir/suite.count" ]]
fi
"$FACTORY_STATUS_BIN" stage-result "${args[@]}" done "Отчёт"
`)
}
