package state

import (
	"testing"
)

// snapshotExpected готовит CAS-аргументы из текущего подтверждённого cursor.
func snapshotExpected(t *testing.T, fixture historicalFixture, attempt string) (int64, string) {
	t.Helper()
	stage, err := fixture.store.ReadStage("51", attempt)
	if err != nil {
		t.Fatal(err)
	}
	return stage.Sequence, stage.HeadEventHash
}

// TestArbiterGateNote проверяет возврат на доработку через переход ворот.
// Повтор от человека сохраняет авторство даже при дословном совпадении текста.
func TestArbiterGateNote(t *testing.T) {
	fixture := seedHistoricalAttempt(t)
	seedHistoricalStage(t, fixture)
	sequence, head := snapshotExpected(t, fixture, fixture.active)
	if _, err := fixture.store.CommitStage(StageCommit{
		Task: "51", Attempt: fixture.active, Node: "check", Outcome: "done",
		ExpectedSequence: sequence, ExpectedHead: head,
	}); err != nil {
		t.Fatal(err)
	}
	gate, err := fixture.store.PauseStage("51", fixture.active,
		mustSnapshot(t, fixture), "human gate: gate_plan")
	if err != nil {
		t.Fatal(err)
	}
	const text = "Сверь журнал с критерием приёмки"
	decision := StageCommit{
		Task: "51", Attempt: fixture.active, Node: "gate_plan", Outcome: "rejected",
		GateActor: ArbiterActor, Reason: text, ExpectedSequence: gate.Sequence, ExpectedHead: gate.HeadEventHash,
	}
	next, replay, err := fixture.store.CommitGate(decision)
	if err != nil || replay || next.CurrentNode != "instrument" {
		t.Fatalf("возврат на доработку: %+v, повтор=%v, %v", next, replay, err)
	}
	note, err := fixture.store.StageInstruction("51", fixture.active, next.CurrentNode)
	if err != nil || note.Actor != ArbiterActor || note.Text != text {
		t.Fatalf("указание ворот: %+v %v", note, err)
	}
	human, err := fixture.store.RewindStage(RewindRequest{
		Task: "51", Attempt: fixture.active, Node: next.CurrentNode, Reason: text,
		ExpectedSequence: next.Sequence, ExpectedHead: next.HeadEventHash,
	})
	if err != nil || human.Sequence != next.Sequence+1 {
		t.Fatalf("смена автора потеряна: %+v %v", human, err)
	}
	actual, err := fixture.store.StageHumanNote("51", fixture.active, next.CurrentNode)
	if err != nil || actual != text {
		t.Fatalf("человек не стал автором: %q %v", actual, err)
	}
}

// TestStageHumanNote проверяет полный жизненный цикл указания человека:
// возврат кладёт, повторное слово обновляет, обычный коммит узла снимает,
// rejected-ворота адресуют цель перехода, recovery-коммит и actor движка
// указание не трогают.
func TestStageHumanNote(t *testing.T) {
	fixture := seedHistoricalAttempt(t)
	seedHistoricalStage(t, fixture)
	const note = "Правь только индекс, миграцию не трогай"
	noteAt := func(node string) string {
		t.Helper()
		actual, err := fixture.store.StageHumanNote("51", fixture.active, node)
		if err != nil {
			t.Fatalf("чтение указания %s: %v", node, err)
		}
		return actual
	}
	if actual := noteAt("check"); actual != "" {
		t.Fatalf("обычный вход в узел получил указание: %q", actual)
	}
	sequence, head := snapshotExpected(t, fixture, fixture.active)
	if _, err := fixture.store.RewindStage(RewindRequest{
		Task: "51", Attempt: fixture.active, Node: "check", Reason: note,
		ExpectedSequence: sequence, ExpectedHead: head,
	}); err != nil {
		t.Fatal(err)
	}
	if actual := noteAt("check"); actual != note {
		t.Fatalf("возврат не доложил указание: %q", actual)
	}
	sequence, head = snapshotExpected(t, fixture, fixture.active)
	const second = "Второе указание вместо первого"
	if _, err := fixture.store.RewindStage(RewindRequest{
		Task: "51", Attempt: fixture.active, Node: "check", Reason: second,
		ExpectedSequence: sequence, ExpectedHead: head,
	}); err != nil {
		t.Fatal(err)
	}
	if actual := noteAt("check"); actual != second {
		t.Fatalf("последнее слово потеряно: %q", actual)
	}
	sequence, head = snapshotExpected(t, fixture, fixture.active)
	if _, err := fixture.store.CommitStage(StageCommit{
		Task: "51", Attempt: fixture.active, Node: "check", Outcome: "done",
		ExpectedSequence: sequence, ExpectedHead: head,
	}); err != nil {
		t.Fatal(err)
	}
	if actual := noteAt("check"); actual != "" {
		t.Fatalf("коммит узла не снял указание: %q", actual)
	}
	if _, err := fixture.store.PauseStage("51", fixture.active,
		mustSnapshot(t, fixture), "gate wait"); err != nil {
		t.Fatal(err)
	}
	sequence, head = snapshotExpected(t, fixture, fixture.active)
	const gateNote = "Диагностику продолжай с гипотезы о кэше"
	if _, _, err := fixture.store.CommitGate(StageCommit{
		Task: "51", Attempt: fixture.active, Node: "gate_plan", Outcome: "rejected",
		Reason: gateNote, ExpectedSequence: sequence, ExpectedHead: head,
	}); err != nil {
		t.Fatal(err)
	}
	if actual := noteAt("instrument"); actual != gateNote {
		t.Fatalf("rejected-ворота не адресовали указание цели: %q", actual)
	}
	if actual := noteAt("check"); actual != "" {
		t.Fatalf("чужой узел получил чужое указание: %q", actual)
	}
	sequence, head = snapshotExpected(t, fixture, fixture.active)
	if _, err := fixture.store.CommitStage(StageCommit{
		Task: "51", Attempt: fixture.active, Node: "instrument", Outcome: "failed",
		Reason: RecoveryCommitReason, ExpectedSequence: sequence, ExpectedHead: head,
	}); err != nil {
		t.Fatal(err)
	}
	if actual := noteAt("instrument"); actual != gateNote {
		t.Fatalf("коммит восстановления снял указание: %q", actual)
	}
	sequence, head = snapshotExpected(t, fixture, fixture.active)
	if _, err := fixture.store.RewindStage(RewindRequest{
		Task: "51", Attempt: fixture.active, Node: "instrument",
		Reason: "Временная инструментация восстановлена после подтверждённой остановки этапа",
		Actor:  "engine", ExpectedSequence: sequence, ExpectedHead: head,
	}); err != nil {
		t.Fatal(err)
	}
	if actual := noteAt("instrument"); actual != gateNote {
		t.Fatalf("возврат движка подменил человеческое слово: %q", actual)
	}
	sequence, head = snapshotExpected(t, fixture, fixture.active)
	if _, err := fixture.store.RewindStage(RewindRequest{
		Task: "51", Attempt: fixture.active, Node: "instrument", Reason: note,
		ExpectedSequence: sequence, ExpectedHead: head,
	}); err != nil {
		t.Fatal(err)
	}
	if actual := noteAt("instrument"); actual != note {
		t.Fatalf("новое человеческое слово не записано: %q", actual)
	}
	// Дословный повтор на стоящий курсор — холостой успех без нового события.
	sequence, head = snapshotExpected(t, fixture, fixture.active)
	if _, err := fixture.store.RewindStage(RewindRequest{
		Task: "51", Attempt: fixture.active, Node: "instrument", Reason: note,
		ExpectedSequence: sequence, ExpectedHead: head,
	}); err != nil {
		t.Fatalf("повтор того же указания отклонён: %v", err)
	}
	if afterSequence, afterHead := snapshotExpected(t, fixture, fixture.active); afterSequence != sequence ||
		afterHead != head {
		t.Fatalf("повтор изменил цепочку: было %d:%s, стало %d:%s", sequence, head, afterSequence, afterHead)
	}
	// Новый текст на тот же стоящий курсор всегда ложится событием.
	sequence, head = snapshotExpected(t, fixture, fixture.active)
	const fresh = "Свежее слово на тот же узел"
	if _, err := fixture.store.RewindStage(RewindRequest{
		Task: "51", Attempt: fixture.active, Node: "instrument", Reason: fresh,
		ExpectedSequence: sequence, ExpectedHead: head,
	}); err != nil {
		t.Fatal(err)
	}
	if actual := noteAt("instrument"); actual != fresh {
		t.Fatalf("новый текст не записан: %q", actual)
	}
}

// mustSnapshot возвращает точный cursor после паузы ворот для CAS-решения.
func mustSnapshot(t *testing.T, fixture historicalFixture) StageSnapshot {
	t.Helper()
	stage, err := fixture.store.ReadStage("51", fixture.active)
	if err != nil || stage.State != "ready" || stage.CurrentNode != "gate_plan" {
		t.Fatalf("ожидался готовый gate_plan: %+v %v", stage, err)
	}
	return stage
}
