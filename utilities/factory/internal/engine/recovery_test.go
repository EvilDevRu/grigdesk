package engine_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"grigdesk.local/tools/utilities/factory/internal/state"
)

func TestUnknownSideEffect(t *testing.T) {
	f := newRouteFixture(t, false)
	profile := filepath.Join(f.profile, "profile.sh")
	raw, err := os.ReadFile(profile)
	if err != nil {
		t.Fatal(err)
	}
	replacement := strings.Replace(string(raw), "  :\n", "  exit 17\n", 1)
	if replacement == string(raw) {
		t.Fatal("фикстура не моделирует падение после эффекта")
	}
	f.write(t, profile, replacement)
	if rc, text := f.start(t, false); rc != 75 {
		t.Fatalf("команда не дошла до контролируемого отказа: rc=%d %s", rc, text)
	}
	attempt := f.attempt(t)
	for i := 0; i < 2; i++ {
		rc, out := f.run(t, "resume", "--attempt", attempt)
		if rc != 75 || !strings.Contains(out, "исход предыдущего вызова не подтверждён") {
			t.Fatalf("неопределённый эффект не остановил resume: rc=%d %s", rc, out)
		}
		f.expectCount(t, "command", "1\n")
	}
}

// Пропуск без вердикта оставляет причину в том же событии, которое остановило
// команду. Карточка после повтора resume показывает тот же комментарий.
func TestCommandSkipReason(t *testing.T) {
	f := newRouteFixture(t, false)
	profile := filepath.Join(f.profile, "profile.sh")
	raw, err := os.ReadFile(profile)
	if err != nil {
		t.Fatal(err)
	}
	const outcome = `"outcome":"skipped","comment":"Стенд не подготовлен"`
	f.write(t, profile, strings.Replace(string(raw), `"outcome":"done","comment":"fixture"`, outcome, 1))
	f.expectStart(t, false)
	id := f.attempt(t)
	stage, err := f.store.ReadStage(testTask, id)
	if err != nil || stage.Stop != "human" {
		t.Fatalf("пропуск не остановил маршрут: %+v %v", stage, err)
	}
	event, err := f.store.ReadStageTail(testTask, id, stage.HeadEventHash)
	if err != nil || event.Data["outcome"] != "skipped" || event.Data["reason"] != "Стенд не подготовлен" {
		t.Fatalf("причина пропуска не записана: %+v %v", event.Data, err)
	}
	if rc, out := f.run(t, "resume", "--attempt", id); rc != 0 {
		t.Fatalf("чтение остановки: rc=%d %s", rc, out)
	}
	if f.projection(t)["VERIFY_COMMENT"] != event.Data["reason"] {
		t.Fatal("проекция потеряла причину пропуска")
	}
	f.expectCount(t, "command", "1\n")
}

// TestPendingTransitionCrash проверяет публичный resume после durable cursor и receipt.
// Второй запуск не выполняет повторный command, а достраивает ранее отставшую витрину.
func TestPendingTransitionCrash(t *testing.T) {
	f := newRouteFixture(t, false)
	f.expectStart(t, true)
	attempt := f.attempt(t)
	before, err := f.store.InitStage(testTask, attempt)
	if err != nil {
		t.Fatal(err)
	}
	f.write(t, filepath.Join(f.dir, "command.count"), "1\n")
	tree := filepath.Join(f.dir, "guard.fixture")
	f.write(t, tree, "проверенные bytes")
	args := []string{testTask, attempt, before.CurrentNode, "done", "0", "", "0", "0", "0", "", "0"}
	if err := f.store.PreparePending(state.PendingRequest{
		Task: testTask, Attempt: attempt, Sequence: before.Sequence, ExpectedHead: before.HeadEventHash,
		Tree: tree, Args: args,
	}); err != nil {
		t.Fatal(err)
	}
	committed, err := f.store.CommitStage(state.StageCommit{
		Task: testTask, Attempt: attempt, Node: before.CurrentNode, Outcome: "done",
		ExpectedSequence: before.Sequence, ExpectedHead: before.HeadEventHash,
	})
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		if rc, text := f.run(t, "resume", "--attempt", attempt); rc != 0 {
			t.Fatalf("resume подтверждённого перехода: rc=%d %s", rc, text)
		}
	}
	f.assertGate(t)
	if f.projection(t)["VERIFY"] != "done" {
		t.Fatal("проекция принятого узла не восстановлена")
	}
	t.Logf("committed command head=%s, effects=1, resumed twice", committed.HeadEventHash)
}

// TestPendingEvidenceRejection восстанавливает остановку после принятия stage event.
// Повторный resume показывает диагноз из receipt без повторного исполнения узла.
func TestPendingEvidenceRejection(t *testing.T) {
	f := scoutFixture(t, "result=done")
	f.catalog = f.publishRoute(t, f.catalog, "Восстановление отказа хука", "skip", "read-agent-terminal")
	f.expectStart(t, true)
	attempt := f.attempt(t)
	before, err := f.store.InitStage(testTask, attempt)
	if err != nil {
		t.Fatal(err)
	}
	tree := filepath.Join(f.dir, "guard.fixture")
	f.write(t, tree, "проверенные bytes")
	verdict, err := state.EncodeRunVerdict("failed", "human", []string{"profile-evidence=Сдача отклонена"}, false)
	if err != nil {
		t.Fatal(err)
	}
	reason := state.EvidenceRejectionReason("manifest: лишний тест")
	args := []string{testTask, attempt, before.CurrentNode, "failed", "0", verdict, "0", "0", "0", reason, "0"}
	if err := f.store.PreparePending(state.PendingRequest{
		Task: testTask, Attempt: attempt, Sequence: before.Sequence, ExpectedHead: before.HeadEventHash,
		Tree: tree, Args: args,
	}); err != nil {
		t.Fatal(err)
	}
	stage, status, rc, err := f.store.ReplayPending(testTask, attempt, tree)
	if rc != 0 || err != nil || status != "committed" {
		t.Fatalf("первый коммит rc=%d, статус=%s: %v", rc, status, err)
	}
	if f.projection(t)["PLAN_COMMENT"] == "manifest: лишний тест" {
		t.Fatal("диагноз появился до проекции")
	}

	for i := 0; i < 2; i++ {
		if rc, output := f.run(t, "resume", "--attempt", attempt); rc != 0 {
			t.Fatalf("resume rc=%d: %s", rc, output)
		}
		after, err := f.store.ReadStage(testTask, attempt)
		if err != nil || after != stage {
			t.Fatalf("resume изменил принятую остановку: %+v %v", after, err)
		}
	}
	assertEvidenceStopped(t, f, stage.Stop, f.projection(t))
	f.expectCount(t, "runner", "")
}
