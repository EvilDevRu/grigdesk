package engine_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// TestProfileTests проверяет опубликованный с нуля маршрут без AUDIT и BROWSER.
// Штатная фабрика получает результат профиля отдельно от заведомо положительного ответа агента.
func TestProfileTests(t *testing.T) {
	for _, outcome := range []string{"done", "failed", "skipped", "dirty", "missing", "unknown", "shared"} {
		t.Run(outcome, func(t *testing.T) {
			var f routeFixture
			if outcome == "shared" {
				f = newRouteFixture(t, false)
			} else {
				f = scoutFixture(t, "result=done")
			}
			f.catalog = f.publishRoute(t, f.catalog, "Проверка формы", "skip", "custom-check")
			f.configureStageTests(t, outcome)
			rc, output := f.start(t, false)
			switch outcome {
			case "missing", "unknown", "shared":
				if rc != 78 || !strings.Contains(output, "MY_CHECK") || !strings.Contains(output, "form-cases") {
					t.Fatalf("ожидался отказ до старта: rc=%d %s", rc, output)
				}
				f.expectCount(t, "runner", "")
				f.expectCount(t, "suite", "")
				return
			case "dirty":
				if rc != 75 || !strings.Contains(output, "workspace guard") {
					t.Fatalf("изменилось дерево: rc=%d %s", rc, output)
				}
				f.expectCount(t, "runner", "PLAN\nDESIGN\n")
				f.expectCount(t, "suite", "MY_CHECK\n")
				return
			}
			if rc != 0 {
				t.Fatalf("старт: rc=%d %s", rc, output)
			}
			f.expectCount(t, "runner", "PLAN\nDESIGN\nMY_CHECK\n")
			f.expectCount(t, "suite", "MY_CHECK\n")
			projection := f.projection(t)
			if !strings.Contains(projection["MY_CHECK_COMMENT"], "MY_CHECK form-cases — "+outcome) {
				t.Fatalf("нет результата профиля: %+v", projection)
			}
			f.checkStageVerdict(t, outcome)
		})
	}
}

// checkStageVerdict сверяет авторитетный переход после сдачи положительного ответа.
// Пропуск обязательного набора возвращается среде, а провал сохраняет указанного владельца.
func (f routeFixture) checkStageVerdict(t *testing.T, outcome string) {
	t.Helper()
	attempt := f.attempt(t)
	cursor, err := f.store.ReadStage(testTask, attempt)
	if err != nil {
		t.Fatal(err)
	}
	if outcome == "done" {
		if cursor.CurrentNode != "gate_accept" || cursor.State != "paused" {
			t.Fatalf("нет перехода к приёмке: %+v", cursor)
		}
		return
	}
	tail, err := f.store.ReadStageTail(testTask, attempt, cursor.HeadEventHash)
	want := map[string]string{"failed": "build", "skipped": "environment"}[outcome]
	verdict, _ := tail.Data["verdict"].(map[string]any)
	if err != nil || tail.Data["outcome"] != "failed" || verdict["owner"] != want {
		t.Fatalf("потерян вердикт тестов: %+v %v", tail, err)
	}
}

// TestProfileTestsRevisit использует только авторские агентские этапы без планирования и аудита.
// После возврата заново проверяем доступность набора и не берём зелёный результат прошлого визита.
func TestProfileTestsRevisit(t *testing.T) {
	f := scoutFixture(t, "result=done")
	f.catalog = f.publishRoute(t, f.catalog, "Авторский маршрут", "skip", "custom-only")
	f.configureStageTests(t, "done")
	f.expectStart(t, false)
	f.expectCount(t, "runner", "DESIGN\nMY_CHECK\n")
	f.expectCount(t, "suite", "MY_CHECK\n")
	id := f.attempt(t)
	rc, out := f.run(t, "goto", "--attempt", id, "--node", "my_check",
		"--expected-stage", gateExact(t, f, id), "--reason", "Нужна свежая проверка")
	if rc != 0 {
		t.Fatalf("goto: rc=%d %s", rc, out)
	}

	f.write(t, filepath.Join(f.dir, "outcome"), "unknown")
	if rc, out = f.run(t, "resume", "--attempt", id); rc != 78 || !strings.Contains(out, "form-cases") {
		t.Fatalf("профиль перестал подтверждать набор: rc=%d %s", rc, out)
	}
	f.expectCount(t, "suite", "MY_CHECK\n")
	f.write(t, filepath.Join(f.dir, "outcome"), "failed")
	if rc, out = f.run(t, "resume", "--attempt", id); rc != 0 {
		t.Fatalf("resume: rc=%d %s", rc, out)
	}
	f.expectCount(t, "suite", "MY_CHECK\nMY_CHECK\n")
	f.expectCount(t, "runner", "DESIGN\nMY_CHECK\nMY_CHECK\n")
	f.checkStageVerdict(t, "failed")
}

// configureStageTests создаёт независимый профиль со своим списком допустимых проверок.
// Обычная команда и прежний хук аудита здесь не должны вызываться ни при каком исходе.
func (f routeFixture) configureStageTests(t *testing.T, outcome string) {
	t.Helper()
	f.write(t, filepath.Join(f.dir, "suite.count"), "")
	if outcome == "missing" {
		return
	}
	profile := filepath.Join(f.profile, "profile.sh")
	raw, err := os.ReadFile(profile)
	if err != nil {
		t.Fatal(err)
	}
	f.write(t, filepath.Join(f.dir, "outcome"), outcome)
	f.write(t, profile, string(raw)+`
profile_route_audit_tests() { return 91; }
profile_route_command() { return 92; }
profile_route_stage_tests() {
  [[ "$1:$2:$3:$4:$6" == '7101:command:my_check:MY_CHECK:form-cases' ]] || return 93
  outcome=$(cat "$FIXTURE_ROOT/outcome")
  if [[ "$5" == describe ]]; then
    [[ "$#" == 6 ]] || return 94
    if [[ "$outcome" == unknown ]]; then
      printf 'other\tДругой набор\n'
    else
      printf 'form-cases\tКонтракт формы\n'
    fi
    return
  fi
  [[ "$5" == run && "$#" == 7 && -f "$7" ]] || return 95
  [[ -f "$ROUTE_V2_ATTEMPT_DIR/artifacts/ticket.json" ]] || return 96
  node -e 'const s=JSON.parse(require("fs").readFileSync(process.argv[1])).stage;
    if (s.id!=="my_check" || s.runKey!=="MY_CHECK") process.exit(1)' "$7" || return 97
  printf '%s\n' "$4" >>"$FIXTURE_ROOT/suite.count"
  if [[ "$outcome" == failed ]]; then
    printf '%s%s\n' '{"schema":1,"outcome":"failed","comment":"form.log: red","failureOwner":"build",' \
      '"findings":[{"id":"red","summary":"red"}]}'
    return
  fi
  if [[ "$outcome" == dirty ]]; then
    echo x > "$FIXTURE_CHECKOUT/unexpected"
    outcome=done
  fi
  printf '{"schema":1,"outcome":"%s","comment":"form.log","failureOwner":null,"findings":[]}\n' "$outcome"
}
`)
	f.write(t, filepath.Join(f.dir, "codex"), `#!/usr/bin/env bash
set -euo pipefail
if [[ ${1:-} == --version ]]; then
  printf '%s\n' 'codex-cli 0.106.0'
  exit 0
fi
dir=$(dirname -- "$0")
prompt="$dir/$FACTORY_RUN_STAGE.prompt"
cat > "$prompt"
printf '%s\n' "$FACTORY_RUN_STAGE" >> "$dir/runner.count"
grep -q 'Контракт формы' "$prompt"
if [[ "$FACTORY_RUN_STAGE" == PLAN ]]; then
  grep -q 'MY_CHECK/profile-tests' "$prompt"
  [[ ! -s "$dir/suite.count" ]]
  echo '<!-- grigdesk-check: MY_CHECK profile-tests -->' > "$STATE_DIR/t7101.plan.md"
elif [[ "$FACTORY_RUN_STAGE" == DESIGN ]]; then
  grep -q 'MY_CHECK' "$prompt"
  [[ ! -s "$dir/suite.count" ]]
else
  [[ "$FACTORY_RUN_STAGE" == MY_CHECK && -s "$dir/suite.count" ]]
  grep -q 'MY_CHECK form-cases' "$prompt"
  grep -q 'form.log' "$prompt"
fi
"$FACTORY_STATUS_BIN" stage-result --task "$FACTORY_RUN_TASK" --stage "$FACTORY_RUN_STAGE" \
  --run-id "$FACTORY_RUN_ID" --epoch "$FACTORY_RUN_EPOCH" done "Отчёт"
`)
}

// TestAuditProfileTests закрепляет за AUDIT явный набор профиля вместо прежнего хука аудита.
// Описание сверяется на старте, повтор идёт только через выделенный хук этапа, а старый
// profile_route_audit_tests и команда доставки не вызываются ни при каком исходе.
func TestAuditProfileTests(t *testing.T) {
	for _, outcome := range []string{"done", "failed", "skipped"} {
		t.Run(outcome, func(t *testing.T) {
			f := scoutFixture(t, "result=done")
			f.catalog = f.publishRoute(t, f.catalog, "Аудит с набором профиля", "skip", "plan-audit-check")
			f.configureAuditStageTests(t, outcome)
			rc, output := f.start(t, false)
			if rc != 0 {
				t.Fatalf("старт: rc=%d %s", rc, output)
			}
			f.expectCount(t, "runner", "PLAN\nSKEPTIC\nAUDIT\n")
			f.expectCount(t, "suite", "AUDIT\n")
			projection := f.projection(t)
			if !strings.Contains(projection["AUDIT_COMMENT"], "form-cases — "+outcome) {
				t.Fatalf("нет результата набора профиля: %+v", projection)
			}
			if outcome == "done" {
				f.checkStageVerdict(t, "done")
				return
			}
			attempt := f.attempt(t)
			cursor, err := f.store.ReadStage(testTask, attempt)
			if err != nil {
				t.Fatal(err)
			}
			tail, err := f.store.ReadStageTail(testTask, attempt, cursor.HeadEventHash)
			verdict, _ := tail.Data["verdict"].(map[string]any)
			owner := map[string]string{"failed": "build", "skipped": "environment"}[outcome]
			if err != nil || tail.Data["outcome"] != "failed" || verdict["owner"] != owner {
				t.Fatalf("потерян вердикт набора: %+v %v", tail, err)
			}
		})
	}
}

// configureAuditStageTests объявляет набор AUDIT через выделенный хук этапа. Прежний хук
// аудита и команда доставки возвращают отказ: их вызов завершил бы запуск ошибкой хоста.
func (f routeFixture) configureAuditStageTests(t *testing.T, outcome string) {
	t.Helper()
	profile := filepath.Join(f.profile, "profile.sh")
	raw, err := os.ReadFile(profile)
	if err != nil {
		t.Fatal(err)
	}
	f.write(t, filepath.Join(f.dir, "suite.count"), "")
	f.write(t, filepath.Join(f.dir, "outcome"), outcome)
	f.write(t, profile, string(raw)+`
profile_route_audit_tests() { return 91; }
profile_route_command() { return 92; }
profile_route_stage_tests() {
  [[ "$1:$2:$3:$4:$6" == '7101:command:audit:AUDIT:form-cases' ]] || return 93
  if [[ "$5" == describe ]]; then
    [[ "$#" == 6 ]] || return 94
    printf 'form-cases\tКонтракт формы\n'
    return
  fi
  [[ "$5" == run && "$#" == 7 && -f "$7" ]] || return 95
  [[ -f "$ROUTE_V2_ATTEMPT_DIR/artifacts/ticket.json" ]] || return 96
  printf 'AUDIT\n' >>"$FIXTURE_ROOT/suite.count"
  outcome=$(cat "$FIXTURE_ROOT/outcome")
  if [[ "$outcome" == failed ]]; then
    printf '%s%s\n' '{"schema":1,"outcome":"failed","comment":"form.log: red","failureOwner":"build",' \
      '"findings":[{"id":"red","summary":"red"}]}'
    return
  fi
  printf '{"schema":1,"outcome":"%s","comment":"form.log","failureOwner":null,"findings":[]}\n' "$outcome"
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
  grep -q 'AUDIT/profile-tests' "$dir/PLAN.prompt"
  grep -q 'Контракт формы' "$dir/PLAN.prompt"
  [[ ! -s "$dir/suite.count" ]]
  plan="$STATE_DIR/t7101.plan.md"
  echo '<!-- grigdesk-check: AUDIT audit-tests -->' > "$plan"
  if "$FACTORY_STATUS_BIN" stage-result "${args[@]}" done 2>"$dir/error"; then exit 91; fi
  grep -q 'audit-tests' "$dir/error"
  echo '<!-- grigdesk-check: AUDIT profile-tests -->' > "$plan"
elif [[ "$FACTORY_RUN_STAGE" == SKEPTIC ]]; then
  grep -q 'Сверь пометки автора' "$dir/SKEPTIC.prompt"
  grep -q 'form-cases' "$dir/SKEPTIC.prompt"
  [[ ! -s "$dir/suite.count" ]]
  grep -q 'AUDIT profile-tests' "$STATE_DIR/t7101.plan.md"
else
  [[ -z "${FACTORY_PLAN_CHECKS:-}" ]]
  grep -q 'AUDIT form-cases' "$dir/AUDIT.prompt"
  grep -q 'form.log' "$dir/AUDIT.prompt"
  [[ -s "$dir/suite.count" ]]
fi
"$FACTORY_STATUS_BIN" stage-result "${args[@]}" done "Отчёт"
`)
}
