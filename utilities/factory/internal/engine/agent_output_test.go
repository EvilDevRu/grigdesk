package engine_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// TestIsolatedCodexOutput проходит настоящий путь запуска от двух репозиториев
// до проверки сдачи и перехода к воротам. Заменён только исполняемый файл Codex.
func TestIsolatedCodexOutput(t *testing.T) {
	for _, mode := range []string{"accept", "reject", "missing"} {
		t.Run(mode, func(t *testing.T) {
			f := scoutFixture(t, "result=done")
			f.catalog = f.publishRoute(t, f.catalog, "Документ изолированного узла", "skip", "write-agent")
			f.configureOutput(t, mode)
			canonical := filepath.Join(f.store.StateDir, "t7101.report.md")
			f.write(t, canonical, "прежний")
			rc, log := f.start(t, false)
			if rc != 0 {
				t.Fatalf("старт rc=%d: %s", rc, log)
			}
			projection := f.projection(t)
			if _, err := os.Stat(filepath.Join(f.dir, "prechecked")); err != nil {
				t.Fatalf("проверка в окружении исполнителя не была вызвана: %v", err)
			}
			wantDocument, wantStatus := "прежний", "failed"
			if mode == "accept" {
				wantDocument, wantStatus = "принятый", "done"
			}
			data, err := os.ReadFile(canonical)
			if err != nil || string(data) != wantDocument || projection["PLAN"] != wantStatus {
				t.Fatalf("статус %s, документ %q, причина %s, %v: %s",
					projection["PLAN"], data, projection["PLAN_COMMENT"], err, log)
			}
			if mode == "missing" && !strings.Contains(projection["PLAN_COMMENT"], "report") {
				t.Fatal("не объяснено отсутствие выходного файла")
			}
			if mode != "missing" {
				copy, err := os.ReadFile(filepath.Join(f.dir, "frozen"))
				if err != nil {
					t.Fatal(err)
				}
				if _, err := os.Lstat(string(copy)); !os.IsNotExist(err) {
					t.Fatalf("временная копия осталась после хука: %v", err)
				}
			}
		})
	}
}

// configureOutput дополняет стенд вторым checkout и настоящим profile-hook.
// Старая витрина обязана оставаться входом до завершения проверки новой сдачи.
func (f routeFixture) configureOutput(t *testing.T, mode string) {
	t.Helper()
	for _, name := range []string{"web-source", "web-tree"} {
		f.runFixture(t, "git", "init", "-qb", "shared-main", filepath.Join(f.dir, name))
	}
	up := filepath.Join(f.profile, "up.sh")
	raw, err := os.ReadFile(up)
	if err != nil {
		t.Fatal(err)
	}
	f.write(t, up, strings.Replace(string(raw), "REPO_COUNT=1", `REPO_COUNT=2
REPO_1_NAME=web
REPO_1_SOURCE=$FIXTURE_ROOT/web-source
REPO_1_WT=$FIXTURE_ROOT/web-tree
REPO_1_BRANCH=shared-main`, 1))
	profile := filepath.Join(f.profile, "profile.sh")
	raw, err = os.ReadFile(profile)
	if err != nil {
		t.Fatal(err)
	}
	f.write(t, profile, string(raw)+`
profile_repositories() {
  printf 'app\t%s\t%s\n' "$FIXTURE_SOURCE" "$FIXTURE_CHECKOUT"
  printf 'web\t%s\t%s\n' "$FIXTURE_ROOT/web-source" "$FIXTURE_ROOT/web-tree"
}
profile_route_stage_output() {
  [[ "$1:$2:$3:$4" == '7101:command:plan:PLAN' ]] || return 90
  printf 'report\n'
}
profile_stage_result_check() { printf '%s\n' "$FIXTURE_ROOT/check"; }
profile_route_node_evidence_check() {
  local doc
  doc=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["artifacts"]["report"])' "$7")
  [[ "$doc" == "$FIXTURE_ROOT/control/".stage-output-* ]] || return 91
  [[ "$(cat "$doc")" == принятый ]] || return 92
  [[ "$(cat "$FIXTURE_ROOT/state/t7101.report.md")" == прежний ]] || return 93
  printf '%s' "$doc" >"$FIXTURE_ROOT/frozen"
  [[ "`+mode+`" != reject ]] || { echo 'отказ проверки'; return 65; }
}
`)
	check := filepath.Join(f.dir, "check")
	f.write(t, check, `#!/bin/bash
set -eu
[[ "$FACTORY_STAGE_OUTPUT" == "$STATE_DIR/logs/runs/t7101/PLAN/$FACTORY_RUN_ID/output/t7101.report.md" ]]
touch "$(dirname "$0")/prechecked"
`)
	if err := os.Chmod(check, 0700); err != nil {
		t.Fatal(err)
	}
	f.write(t, filepath.Join(f.dir, "codex"), `#!/usr/bin/env bash
set -euo pipefail
if [[ ${1:-} == --version ]]; then printf '%s\n' 'codex-cli 0.106.0'; exit 0; fi
dir=$(dirname -- "$0")
cat > "$dir/prompt"
grep -Fq -- "$FACTORY_STAGE_OUTPUT" "$dir/prompt"
test "$PWD" = "$dir/checkout"
test "$(printf '%s\n' "$@" | grep -Fx -- "$dir/web-tree")" = "$dir/web-tree"
test "$(printf '%s\n' "$@" | grep -Fx -- "${FACTORY_STAGE_OUTPUT%/*}")" = "${FACTORY_STAGE_OUTPUT%/*}"
if printf '%s\n' "$@" | grep -Fx -e "$dir/state" -e "$dir/control" -e "$dir/web-source"; then exit 96; fi
if [[ "`+mode+`" != missing ]]; then printf 'принятый' > "$FACTORY_STAGE_OUTPUT"; fi
"$FACTORY_STATUS_BIN" stage-result --task "$FACTORY_RUN_TASK" --stage "$FACTORY_RUN_STAGE" \
 --run-id "$FACTORY_RUN_ID" --epoch "$FACTORY_RUN_EPOCH" done "готово"
`)
}
