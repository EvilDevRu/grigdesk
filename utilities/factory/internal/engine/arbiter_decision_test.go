package engine_test

import (
	"strings"
	"testing"

	"grigdesk.local/tools/utilities/factory/internal/state"
)

// TestArbiterGate проверяет подпись решения и повтор над тем же head.
// Человек с тем же вердиктом не может подтвердить машинное решение как своё.
func TestArbiterGate(t *testing.T) {
	f := newRouteFixture(t, false)
	f.expectStart(t, false)
	id := f.attempt(t)
	exact := gateExact(t, f, id)
	base := []string{"--attempt", id, "--node", "gate_accept", "--decision", "approved", "--actor"}
	for _, invalid := range [][]string{
		{state.ArbiterActor, "--commit-only"},
		{state.ArbiterActor, "--expected-stage", exact},
		{"engine", "--commit-only", "--expected-stage", exact},
	} {
		if rc, out := f.run(t, "gate", append(base, invalid...)...); rc == 0 {
			t.Fatalf("принята недопустимая команда ворот %v: %s", invalid, out)
		}
	}

	human := gateOptions(id, exact, "approved")
	args := append(human, "--actor", state.ArbiterActor)
	for range 2 {
		if rc, out := f.run(t, "gate", args...); rc != 0 {
			t.Fatalf("решение арбитра не принято: rc=%d %s", rc, out)
		}
	}
	if rc, out := f.run(t, "gate", human...); rc != 75 {
		t.Fatalf("повтор от другого автора принят: rc=%d %s", rc, out)
	}
	stage, err := f.store.ReadStage(testTask, id)
	if err != nil || stage.Sequence != 3 {
		t.Fatalf("ожидался один commit ворот: %+v %v", stage, err)
	}
	event, err := f.store.ReadStageTail(testTask, id, stage.HeadEventHash)
	if err != nil || event.Data["actor"] != state.ArbiterActor || event.Data["outcome"] != "approved" {
		t.Fatalf("потерян автор ворот: %+v %v", event.Data, err)
	}
	history, err := f.store.ReadStageHistory(testTask, id, stage.HeadEventHash)
	if err != nil || history.Gates["gate_accept"].Status != "approved" {
		t.Fatalf("потеряно решение арбитра в контексте: %+v %v", history, err)
	}
}

// TestArbiterRewindInstruction проверяет доставку и авторство решения до самого промпта.
// Настоящее указание человека и запись арбитра не должны смешиваться при повторе этапа.
func TestArbiterRewindInstruction(t *testing.T) {
	f := scoutFixture(t, "result=done")
	f.catalog = f.publishRoute(t, f.catalog, "Указание арбитра", "skip", "read-agent")
	writeCaptureRunner(t, f)
	f.expectStart(t, false)
	id := f.attempt(t)
	note := "Сверь журнал\nповтори проверку"
	exact := gateExact(t, f, id)
	args := []string{"--attempt", id, "--actor", state.ArbiterActor, "--reason", note, "--node", "plan"}
	if rc, out := f.run(t, "goto", args...); rc == 0 {
		t.Fatalf("автоматический возврат без head принят: %s", out)
	}
	if rc, out := f.run(t, "goto", append(args, "--expected-stage", exact)...); rc != 0 {
		t.Fatalf("возврат арбитра не принят: rc=%d %s", rc, out)
	}
	if text, err := f.store.StageHumanNote(testTask, id, "plan"); err != nil || text != "" {
		t.Fatalf("решение приписано человеку: %q %v", text, err)
	}
	if rc, out := f.run(t, "resume", "--attempt", id); rc != 0 {
		t.Fatalf("resume rc=%d %s", rc, out)
	}
	prompt := capturePrompt(t, f, "2")
	if !strings.Contains(prompt, "## Указание арбитра при возврате на этот узел") ||
		!strings.Contains(prompt, "> Сверь журнал\n> повтори проверку") ||
		strings.Contains(prompt, "## Указание человека при возврате") {
		t.Fatalf("потеряно авторство или текст решения: %s", prompt)
	}
}
