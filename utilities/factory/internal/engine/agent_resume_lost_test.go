package engine_test

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"testing"
	"time"
)

// TestResumeLostRunner проверяет самолечение при resume после смерти дерева:
// осиротевшее открытое исполнение с мёртвым исполнителем закрывается причиной
// runner_lost, и попытка продолжается штатно; живой исполнитель сохраняет отказ.
func TestResumeLostRunner(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("фикстура проверяет Linux-сессии и сигналы")
	}
	f := scoutFixture(t, "result=done")
	f.catalog = f.publishRoute(t, f.catalog, "Потерянный исполнитель", "skip", "read-agent")
	configureClosedAgent(t, f, "signal")

	id := f.killOrchestratorMidRun(t)
	assertLifecycleOpenExecutions(t, f, id, 1)

	// Исполнитель (sleep в своей сессии) пережил оркестратора: повтор запрещён.
	rc, output := f.run(t, "resume", "--attempt", id)
	if rc != 75 || !strings.Contains(output, "исход предыдущего запуска не подтверждён") {
		t.Fatalf("живой исполнитель пропущен: rc=%d %s", rc, output)
	}
	assertLifecycleOpenExecutions(t, f, id, 1)
	assertRefusedProjection(t, f)

	// Гибель исполнителя делает исход прежнего запуска проверяемым фактом.
	// Запуск этапа из .active фиксируется до продолжения: следующий запуск
	// попытки перезапишет запись своей эпохой.
	lostRun := activeRunID(t, f)
	killLostRunnerProcess(t, f)
	rc, output = f.run(t, "resume", "--attempt", id)
	if rc != 0 {
		t.Fatalf("resume после потери исполнителя: rc=%d %s", rc, output)
	}
	assertRunnerLostClose(t, f, id, lostRun)
	f.expectCount(t, "runner", "1\n1\n")
	stage, err := f.store.ReadStage(testTask, id)
	if err != nil || stage.CurrentNode != "gate_accept" || stage.State != "paused" {
		t.Fatalf("курсор после самолечения: %+v %v", stage, err)
	}
	if value := f.projection(t)["START_REFUSED"]; value != "" {
		t.Fatalf("маркер отказа пережил успешный запуск: %q", value)
	}

	// Повторное продолжение не дозаписывает второе закрытие того же исполнения.
	if rc, output := f.run(t, "resume", "--attempt", id); rc != 0 {
		t.Fatalf("повторный resume: rc=%d %s", rc, output)
	}
	if closes := countLostCloses(t, f, id); closes != 1 {
		t.Fatalf("закрытий runner_lost: %d", closes)
	}
}

// killOrchestratorMidRun запускает маршрут, ждёт запуска исполнителя и убивает
// оркестратор вне протокола остановки. Дерево исполнителя остаётся живым.
func (f routeFixture) killOrchestratorMidRun(t *testing.T) string {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 40*time.Second)
	defer cancel()
	cmd := f.factoryCommand(ctx, "start", "--route", "command",
		"--ticket-json", filepath.Join(f.dir, "ticket.json"), "--expected-catalog-hash", f.catalog)
	var output bytes.Buffer
	cmd.Stdout, cmd.Stderr = &output, &output
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(20 * time.Second)
	for {
		if stat, err := os.Stat(filepath.Join(f.dir, "runner.count")); err == nil && stat.Size() > 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("исполнитель этапа не запустился")
		}
		time.Sleep(20 * time.Millisecond)
	}
	if err := cmd.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	_, _ = cmd.Process.Wait()
	return f.attempt(t)
}

// lostRunnerOwner читает владельца дерева исполнителя из control/runner-processes.
// Запись осталась после смерти оркестратора: unregister отменённого запуска не выполнялся.
func lostRunnerOwner(t *testing.T, f routeFixture) int {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(f.store.ControlDir, "runner-processes", "t"+testTask+".go.json"))
	if err != nil {
		t.Fatal(err)
	}
	var entry struct {
		Owner struct {
			PID int
		}
	}
	if err := json.Unmarshal(raw, &entry); err != nil || entry.Owner.PID <= 1 {
		t.Fatalf("запись владельца исполнителя: %s (%v)", raw, err)
	}
	return entry.Owner.PID
}

// killLostRunnerProcess завершает дерево исполнителя, оставшееся после смерти
// оркестратора, и дожидается исчезновения процесса из /proc.
func killLostRunnerProcess(t *testing.T, f routeFixture) {
	t.Helper()
	pid := lostRunnerOwner(t, f)
	process, err := os.FindProcess(pid)
	if err != nil {
		t.Fatal(err)
	}
	if err := process.Kill(); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(5 * time.Second)
	for {
		if err := syscall.Kill(pid, 0); err != nil {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("исполнитель %d не завершился", pid)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func assertRefusedProjection(t *testing.T, f routeFixture) {
	t.Helper()
	projection := f.projection(t)
	if projection["START_REFUSED"] != "stale_execution" {
		t.Fatalf("маркер отказа не записан: %v", projection["START_REFUSED"])
	}
	if projection["ORCH_PID"] != "" {
		t.Fatalf("ORCH_PID не очищен после отказа: %q", projection["ORCH_PID"])
	}
	if projection["ORCH_STARTED_AT_MS"] == "" {
		t.Fatal("нет времени подготовки последнего запуска")
	}
}

// assertLifecycleOpenExecutions считает незакрытые исполнения узла плана.
func assertLifecycleOpenExecutions(t *testing.T, f routeFixture, id string, want int) {
	t.Helper()
	if open := countOpenExecutions(t, f, id); len(open) != want {
		t.Fatalf("открытых исполнений %d, ожидалось %d: %v", len(open), want, open)
	}
}

// assertRunnerLostClose сверяет единственное закрытие runner_lost с деталями.
// lostRun — identity запуска этапа из .active записи на момент закрытия.
func assertRunnerLostClose(t *testing.T, f routeFixture, id, lostRun string) {
	t.Helper()
	open, closes, runs := executionLedger(t, f, id)
	if len(open) != 0 || len(closes) != 1 {
		t.Fatalf("открытые %v, закрытий runner_lost %d", open, len(closes))
	}
	loss := closes[0]
	if loss.started["nodeExecutionId"] != loss.finished["nodeExecutionId"] ||
		loss.started["spanId"] != loss.finished["spanId"] ||
		loss.started["orchestratorSessionId"] != loss.finished["orchestratorSessionId"] ||
		loss.started["nodeVisitId"] != loss.finished["nodeVisitId"] ||
		loss.started["nodeId"] != loss.finished["nodeId"] {
		t.Fatalf("смена scope при закрытии: %v → %v", loss.started, loss.finished)
	}
	if loss.details["status"] != "interrupted" || loss.details["reasonCode"] != "runner_lost" ||
		loss.details["durationFidelity"] != "wall" ||
		loss.details["productOutcomeSource"] != "none" || loss.details["productOutcome"] != nil ||
		loss.details["evidenceSha256"] != nil || integerOf(loss.details["retryBudgetAfter"]) != 0 {
		t.Fatalf("детали закрытия: %v", loss.details)
	}
	if loss.details["finalRunId"] != lostRun {
		t.Fatalf("finalRunId %v не совпал с записью запуска этапа %s",
			loss.details["finalRunId"], lostRun)
	}
	started, startErr := time.Parse("2006-01-02T15:04:05.000Z", stringFieldOf(loss.started["at"]))
	finished, finishErr := time.Parse("2006-01-02T15:04:05.000Z", stringFieldOf(loss.finished["at"]))
	if startErr != nil || finishErr != nil {
		t.Fatalf("время событий: %v %v", startErr, finishErr)
	}
	if ms := finished.Sub(started).Milliseconds(); ms != integerOf(loss.details["durationMs"]) || ms < 0 {
		t.Fatalf("durationMs %v не совпал с интервалом старта (%d мс)",
			loss.details["durationMs"], ms)
	}
	if len(runs) != 2 {
		t.Fatalf("исполнений в визитах узла: %d", len(runs))
	}
}

// executionLedger читает журнал попытки и раскладывает исполнения текущего
// курсора, как это делает beginAgentVisit: незакрытые исполнения визитов с
// head-хэшем курсора, закрытия runner_lost и все записи стартов узла плана.
// Успешное исполнение остаётся без закрытия по устройству журнала, поэтому
// «открытые» считаются только для визитов текущего курсора.
type lostClose struct {
	started, finished map[string]any
	details           map[string]any
}

func executionLedger(t *testing.T, f routeFixture, id string) (
	[]string, []lostClose, []map[string]any,
) {
	t.Helper()
	events, err := f.store.ReadLifecycle(testTask, id)
	if err != nil {
		t.Fatal(err)
	}
	stage, err := f.store.ReadStage(testTask, id)
	if err != nil {
		t.Fatal(err)
	}
	prior := make(map[string]bool)
	started := make(map[string]map[string]any)
	var open []string
	var closes []lostClose
	var runs []map[string]any
	for _, event := range events {
		row := event.Data
		if row["kind"] != "node_visit_started" && row["nodeId"] != "plan" {
			continue
		}
		visit := stringFieldOf(row["nodeVisitId"])
		if row["kind"] == "node_visit_started" {
			details, _ := row["details"].(map[string]any)
			if details["stageEventHash"] == stage.HeadEventHash {
				prior[visit] = true
			}
			continue
		}
		execution := stringFieldOf(row["nodeExecutionId"])
		if row["kind"] == "node_execution_started" {
			started[execution] = row
			runs = append(runs, row)
			if prior[visit] {
				open = append(open, execution)
			}
			continue
		}
		start, ok := started[execution]
		if !ok {
			t.Fatalf("закрытие без старта: %v", row)
		}
		details, _ := row["details"].(map[string]any)
		if details["reasonCode"] == "runner_lost" {
			closes = append(closes, lostClose{started: start, finished: row, details: details})
		}
		delete(started, execution)
	}
	return open, closes, runs
}

func countOpenExecutions(t *testing.T, f routeFixture, id string) []string {
	t.Helper()
	open, _, _ := executionLedger(t, f, id)
	return open
}

func countLostCloses(t *testing.T, f routeFixture, id string) int {
	t.Helper()
	_, closes, _ := executionLedger(t, f, id)
	return len(closes)
}

// activeRunID читает identity запуска этапа из контрольной записи runs/<task>/PLAN.active.
// После успешного продолжения запись хранит завершённый run id прежней эпохи.
func activeRunID(t *testing.T, f routeFixture) string {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(f.store.ControlDir, "runs", "t"+testTask, "PLAN.active"))
	if err != nil {
		t.Fatal(err)
	}
	for _, line := range strings.Split(string(raw), "\n") {
		if name, value, _ := strings.Cut(line, "="); name == "RUN_ID" {
			return value
		}
	}
	t.Fatalf("RUN_ID не найден: %s", raw)
	return ""
}

func stringFieldOf(value any) string {
	text, _ := value.(string)
	return text
}

func integerOf(value any) int64 {
	number, _ := value.(json.Number)
	parsed, _ := number.Int64()
	return parsed
}
