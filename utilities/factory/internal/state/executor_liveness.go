package state

import (
	"encoding/json"
	"encoding/json/jsontext"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"

	"grigdesk.local/tools/utilities/factory/internal/host"
)

// ExecutorVerdict — проверяемый вывод о живости исполнителя открытого исполнения.
// Unknown означает «доказательств недостаточно»: отказ запуска в этом случае сохраняется.
type ExecutorVerdict string

const (
	ExecutorAlive   ExecutorVerdict = "alive"
	ExecutorLost    ExecutorVerdict = "lost"
	ExecutorUnknown ExecutorVerdict = "unknown"
)

// StageExecutor — вывод проверки и опорные факты для честного закрытия визита.
type StageExecutor struct {
	Verdict ExecutorVerdict
	RunID   string
	Epoch   uint64
	Owners  []int
	Found   []int
}

// InspectStageExecutor сверяет записи активного запуска этапа и процесса
// исполнителя с /proc и сводит доказательства к одному выводу. Запись
// control/runs/<task>/<STAGE>.active определяет запуск открытого исполнения;
// записи control/runner-processes и цензура среды дают факт живости.
// Отсутствие записей само по себе ничего не доказывает: они подчистаются
// вместе с деревом, поэтому решает только проверка живых процессов.
// Вызывающий держит lock оркестратора этой попытки.
func (s Store) InspectStageExecutor(task, attempt, stage string) (StageExecutor, error) {
	if !taskPattern.MatchString(task) || !attemptPattern.MatchString(attempt) ||
		!runStagePattern.MatchString(stage) {
		return StageExecutor{}, fmt.Errorf("liveness: нужна точная identity этапа")
	}
	lock, err := s.openTask(task, false)
	if err != nil {
		return StageExecutor{}, err
	}
	defer lock.close()
	root, err := openControl(s.ControlDir, false)
	if err != nil {
		return StageExecutor{}, err
	}
	defer root.Close()
	runID, epoch, ok, err := readActiveStageRun(root, task, stage, attempt)
	if err != nil || !ok {
		return StageExecutor{Verdict: ExecutorUnknown}, err
	}
	owners := readRunnerProcessOwners(root, task, attempt, stage, runID, epoch)
	result := StageExecutor{RunID: runID, Epoch: epoch}
	result.Verdict, result.Found = executorVerdict(owners, host.StillRunning, func() ([]int, bool) {
		pids, err := host.RunEnvironmentCensus(host.RunMarkers(task, attempt, stage))
		if err != nil {
			return nil, false
		}
		return pids, true
	})
	for _, owner := range owners {
		result.Owners = append(result.Owners, owner.PID)
	}
	return result, nil
}

// readActiveStageRun читает точную identity активного запуска этапа.
// Запись другой попытки, поколения или уже завершённый запуск вывод не дают:
// закрытие исполнения поверх чужого или принятого результата недопустимо.
func readActiveStageRun(
	root *os.Root, task, stage, attempt string,
) (string, uint64, bool, error) {
	name := filepath.Join("runs", "t"+task, stage+".active")
	raw, err := readTrusted(root, name, runRecordLimit, ownerMode)
	if errors.Is(err, os.ErrNotExist) {
		return "", 0, false, nil
	}
	if err != nil {
		return "", 0, false, err
	}
	fields, err := parseRunFields(raw)
	if err != nil {
		return "", 0, false, nil
	}
	epoch, parseErr := strconv.ParseUint(fields["EPOCH"], 10, 64)
	id := RunIdentity{Task: task, Attempt: attempt, Stage: stage, ID: fields["RUN_ID"], Epoch: epoch}
	if fields["SCHEMA"] != "1" || fields["STATE"] != "active" || fields["ATTEMPT_ID"] != attempt ||
		fields["TOKEN_HASH"] == "" || parseErr != nil || !id.Valid() {
		return "", 0, false, nil
	}
	return id.ID, epoch, true, nil
}

// readRunnerProcessOwners собирает владельцев из control/runner-processes,
// чьи записи относятся к активному запуску этого этапа. Чужая или испорченная
// запись кандидатом не становится: она ничего не доказывает о живости.
func readRunnerProcessOwners(
	root *os.Root, task, attempt, stage, runID string, epoch uint64,
) []host.ProcessIdentity {
	var owners []host.ProcessIdentity
	if owner, ok := readStageRunnerOwner(root, task, attempt, stage, runID, epoch); ok {
		owners = append(owners, owner)
	}
	if owner, ok := readLauncherOwner(root, task, stage, runID, epoch); ok {
		owners = append(owners, owner)
	}
	return owners
}

// readStageRunnerOwner разбирает JSON-запись Go-адаптера с полной identity
// лидера дерева. Форма записи сверяется так же строго, как при чтении настроек.
func readStageRunnerOwner(
	root *os.Root, task, attempt, stage, runID string, epoch uint64,
) (host.ProcessIdentity, bool) {
	raw, err := readTrusted(root, stageRunnerProcessPath(task), runRecordLimit, ownerMode)
	if err != nil {
		return host.ProcessIdentity{}, false
	}
	var entry stageRunnerProcess
	if !jsontext.Value(raw).IsValid() || json.Unmarshal(raw, &entry) != nil ||
		entry.Schema != 1 || entry.ID.Task != task || !entry.ID.Valid() ||
		!runnerNode.MatchString(entry.Node) || !runnerProvider.MatchString(entry.Actual.Provider) ||
		!entry.Actual.validSpeed() ||
		entry.ID.ID != entry.Actual.Run.ID || entry.ID.Epoch != entry.Actual.Run.Epoch {
		return host.ProcessIdentity{}, false
	}
	if entry.ID.Attempt != attempt || entry.ID.Stage != stage ||
		entry.ID.ID != runID || entry.ID.Epoch != epoch || entry.Owner.PID <= 1 {
		return host.ProcessIdentity{}, false
	}
	return entry.Owner, true
}

// readLauncherOwner разбирает текстовую запись launcher-а браузерного запуска.
// Запись не привязана к попытке, поэтому принадлежность запуску даёт сверка
// этапа, run id и эпохи с уже проверенной записью runs/<task>/<STAGE>.active.
func readLauncherOwner(
	root *os.Root, task, stage, runID string, epoch uint64,
) (host.ProcessIdentity, bool) {
	raw, err := readTrusted(root, filepath.Join("runner-processes", "t"+task+".active"),
		runRecordLimit, ownerMode)
	if err != nil {
		return host.ProcessIdentity{}, false
	}
	fields, err := parseRunFields(raw)
	if err != nil || fields["SCHEMA"] != "1" || fields["STATE"] != "active" ||
		fields["TASK"] != task || fields["STAGE"] != stage ||
		fields["RUN_ID"] != runID || fields["EPOCH"] != strconv.FormatUint(epoch, 10) {
		return host.ProcessIdentity{}, false
	}
	pid, pidErr := strconv.Atoi(fields["PID"])
	group, groupErr := strconv.Atoi(fields["PGID"])
	session, sessionErr := strconv.Atoi(fields["SESSION"])
	if pidErr != nil || groupErr != nil || sessionErr != nil ||
		pid <= 1 || group != pid || session != pid || fields["STARTTIME"] == "" {
		return host.ProcessIdentity{}, false
	}
	return host.ProcessIdentity{PID: pid, Group: group, Session: session,
		Start: fields["STARTTIME"]}, true
}

// executorVerdict сводит доказательства живости к одному выводу. Живой владелец
// из записей или процесс с маркерами запуска в среде означают живого исполнителя;
// пустая цензура среды или опровергнутые владельцы — потерянного. Когда цензура
// недоступна, а записи отсутствуют или не относятся к запуску, доказательств нет.
// Функция чистая: в тестах подставляются зонд живости и цензура.
func executorVerdict(
	owners []host.ProcessIdentity,
	alive func(host.ProcessIdentity) bool,
	census func() ([]int, bool),
) (ExecutorVerdict, []int) {
	for _, owner := range owners {
		if alive(owner) {
			return ExecutorAlive, nil
		}
	}
	if pids, ok := census(); ok {
		if len(pids) != 0 {
			return ExecutorAlive, pids
		}
		return ExecutorLost, nil
	}
	if len(owners) != 0 {
		return ExecutorLost, nil
	}
	return ExecutorUnknown, nil
}
