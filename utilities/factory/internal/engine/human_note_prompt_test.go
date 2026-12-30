package engine_test

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// TestGotoCommandWithoutComment проводит через CLI служебную причину веб-карточки.
// Возврат обновляет курсор командного узла и сохраняет журнал без указания для агента.
func TestGotoCommandWithoutComment(t *testing.T) {
	f := newRouteFixture(t, false)
	f.expectStart(t, false)
	id := f.attempt(t)
	before, err := f.store.ReadStage(testTask, id)
	if err != nil {
		t.Fatal(err)
	}
	exact := fmt.Sprintf("%d:%s", before.Sequence, before.HeadEventHash)
	rc, out := f.run(t, "goto", "--attempt", id, "--node", "verify",
		"--expected-stage", exact, "--reason", "возврат из GrigDesk")
	if rc != 0 {
		t.Fatalf("возврат без комментария: rc=%d, %s", rc, out)
	}
	after, err := f.store.ReadStage(testTask, id)
	if err != nil || after.CurrentNode != "verify" || after.State != "ready" || after.Sequence != before.Sequence+1 {
		t.Fatalf("курсор не вернулся на verify: %+v, %v", after, err)
	}
	if note, err := f.store.StageHumanNote(testTask, id, "verify"); err != nil || note != "" {
		t.Fatalf("служебная причина стала указанием: %q, %v", note, err)
	}
}

// writeCaptureRunner заменяет фейкового провайдера на писателя промптов.
// Каждый вызов сохраняет полученный prompt отдельным файлом и закрывает узел done.
func writeCaptureRunner(t *testing.T, f routeFixture) {
	t.Helper()
	path := filepath.Join(f.dir, "codex")
	f.write(t, path, `#!/usr/bin/env bash
set -euo pipefail
if [[ ${1:-} == --version ]]; then
  printf '%s\n' 'codex-cli 0.106.0'
  exit 0
fi
dir=$(dirname -- "$0")
prompt=$(cat)
printf '1\n' >>"$dir/runner.count"
n=$(wc -l <"$dir/runner.count")
printf '%s\n' "$prompt" >"$dir/prompt.$n.txt"
"$FACTORY_STATUS_BIN" stage-result --task "$FACTORY_RUN_TASK" \
  --stage "$FACTORY_RUN_STAGE" --run-id "$FACTORY_RUN_ID" --epoch "$FACTORY_RUN_EPOCH" done
`)
	if err := os.Chmod(path, 0700); err != nil {
		t.Fatal(err)
	}
}

// capturePrompt возвращает промпт сохранённого запуска исполнителя.
func capturePrompt(t *testing.T, f routeFixture, number string) string {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(f.dir, "prompt."+number+".txt"))
	if err != nil {
		t.Fatalf("нет промпта запуска %s: %v", number, err)
	}
	return string(raw)
}

// TestHumanNoteReachesAgentPrompt проверяет доставку указания до реального prompt.
// Первый заход входит обычным ходом и блока не получает; goto с указанием возвращает
// узел, и повторный заход видит блок последним, с построчной цитатой многострочного
// текста. Возврат с непустым указанием на не-agent узел отклоняется, а механика
// движка с actor ходит без ограничения получателя.
func TestHumanNoteReachesAgentPrompt(t *testing.T) {
	f := scoutFixture(t, "result=done")
	f.catalog = f.publishRoute(t, f.catalog, "Указание агенту", "skip", "read-agent")
	writeCaptureRunner(t, f)
	f.expectStart(t, false)
	first := capturePrompt(t, f, "1")
	if strings.Contains(first, "Указание человека при возврате") {
		t.Fatal("обычный вход получил блок указания")
	}
	id := f.attempt(t)
	gotoOptions := func(node, exact string, extra ...string) []string {
		return append([]string{"--attempt", id, "--node", node, "--expected-stage", exact}, extra...)
	}
	rejected := "указание возврата нельзя доставить"
	if rc, out := f.run(t, "goto", gotoOptions("gate_accept",
		gateExact(t, f, id), "--reason", "текст")...); rc != 78 ||
		!strings.Contains(out, rejected) {
		t.Fatalf("ворота приняли указание: rc=%d %s", rc, out)
	}
	engineReason := "Временная инструментация восстановлена после подтверждённой остановки этапа"
	if rc, out := f.run(t, "goto", gotoOptions("gate_accept", gateExact(t, f, id),
		"--actor", "engine", "--reason", engineReason)...); rc != 0 {
		t.Fatalf("механика движка без указания получателю: rc=%d %s", rc, out)
	}
	note := "Правь только индекс\nмиграцию не трогай"
	if rc, out := f.run(t, "goto", gotoOptions("plan", gateExact(t, f, id), "--reason", note)...); rc != 0 {
		t.Fatalf("goto на агент не принят: rc=%d %s", rc, out)
	}
	if rc, out := f.run(t, "resume", "--attempt", id); rc != 0 {
		t.Fatalf("resume rc=%d: %s", rc, out)
	}
	second := capturePrompt(t, f, "2")
	// В обоих заходах Codex должен знать, как сдать результат текущего запуска.
	for _, prompt := range []string{first, second} {
		if strings.Count(prompt, `"$FACTORY_STATUS_BIN" stage-result`) != 1 {
			t.Fatal("ожидалась одна команда сдачи результата для Codex")
		}
	}

	if !strings.Contains(second, "## Указание человека при возврате на этот узел") {
		t.Fatalf("блок указания не доехал до промпта: %s", second)
	}
	if !strings.Contains(second, "> Правь только индекс\n> миграцию не трогай") {
		t.Fatalf("многострочное указание потеряло цитату: %s", second)
	}
	const closing = "зафиксируй результат с объяснением, что именно не сходится."
	if !strings.HasSuffix(strings.TrimRight(second, "\n"), closing) {
		t.Fatalf("блок указания не последний в промпте: %s", second)
	}
	if strings.Contains(second, engineReason) {
		t.Fatal("причина движка попала в человеческое указание")
	}
}

// gateExact строит строку exact stage из подтверждённого cursor ворот.
func gateExact(t *testing.T, f routeFixture, attempt string) string {
	t.Helper()
	stage, err := f.store.ReadStage(testTask, attempt)
	if err != nil || stage.CurrentNode != "gate_accept" {
		t.Fatalf("ожидались ворота: %+v %v", stage, err)
	}
	return fmt.Sprintf("%d:%s", stage.Sequence, stage.HeadEventHash)
}
