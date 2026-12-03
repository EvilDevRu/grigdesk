package engine_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// TestAgentExhaustionReason проходит через два чистых выхода CLI без заявки.
// Причина должна пережить запись квитанции и читаться вместе с остановленным курсором.
func TestAgentExhaustionReason(t *testing.T) {
	f := scoutFixture(t, "result=done")
	f.catalog = f.publishRoute(t, f.catalog, "Исчерпание повторов", "skip", "read-agent")
	cli := filepath.Join(f.dir, "codex")
	f.write(t, cli, `#!/usr/bin/env bash
set -euo pipefail
if [[ ${1:-} == --version ]]; then
  printf '%s\n' 'codex-cli 0.106.0'
  exit 0
fi
cat >/dev/null
printf '1\n' >>"$(dirname -- "$0")/runner.count"
printf 'Отчёт без сдачи\n' >"$STATE_DIR/t$FACTORY_RUN_TASK.report.md"
`)
	f.expectStart(t, false)
	f.expectCount(t, "runner", "1\n1\n")

	attempt := f.attempt(t)
	stage, err := f.store.ReadStage(testTask, attempt)
	if err != nil || stage.State != "stopped" || stage.Stop != "human" {
		t.Fatalf("ожидалась остановка у человека: %+v %v", stage, err)
	}
	tail, err := f.store.ReadStageTail(testTask, attempt, stage.HeadEventHash)
	const reason = "исчерпан бюджет повторов: 2 захода без результата, последний — no_result"
	if err != nil || tail.Data["node"] != "plan" || tail.Data["outcome"] != "exhausted" ||
		tail.Data["reason"] != reason || tail.Data["verdict"] != nil {
		t.Fatalf("исчерпание должно хранить причину хоста без вердикта: %v, %v", tail.Data, err)
	}

	projection := f.projection(t)
	if projection["PLAN"] != "exhausted" || projection["PLAN_COMMENT"] != reason {
		t.Fatalf("проекция не сохранила причину: %q, %q", projection["PLAN"], projection["PLAN_COMMENT"])
	}
	log, err := os.ReadFile(filepath.Join(f.store.StateDir, "logs", "t"+testTask+".stages.log"))
	if err != nil || !strings.Contains(string(log), "PLAN: маршрут остановлен: human — "+reason) {
		t.Fatalf("в журнале нет причины исчерпания: %s, %v", log, err)
	}
}
