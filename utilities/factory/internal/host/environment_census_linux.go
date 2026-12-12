//go:build linux

package host

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// RunEnvironmentCensus перечисляет /proc и возвращает PID живых процессов,
// чья среда несёт все переданные записи «ИМЯ=значение» целиком. Записи
// сравниваются как отдельные элементы environ, а не подстрокой: совпадение
// внутри другой переменной доказательством запуска не считается.
// Движок передаёт исполнителю ровно эти маркеры через FACTORY_RUN_*,
// поэтому найденный процесс — проверяемый факт живого запуска этого этапа.
func RunEnvironmentCensus(wanted []string) ([]int, error) {
	if len(wanted) == 0 {
		return nil, errors.New("census: нужен непустой набор записей среды")
	}
	entries, err := os.ReadDir("/proc")
	if err != nil {
		return nil, err
	}
	var found []int
	for _, entry := range entries {
		pid, err := strconv.Atoi(entry.Name())
		if err != nil || !entry.IsDir() {
			continue
		}
		identity, err := readIdentity(pid, "")
		if errors.Is(err, errNoProcess) || identity.State == "Z" || identity.State == "X" {
			continue
		}
		// Чужой или выгружаемый процесс нельзя прочитать, но исполнители
		// запускаются тем же пользователем: пропуск неизвестного — не доказательство.
		if err != nil {
			continue
		}
		raw, err := os.ReadFile(filepath.Join("/proc", strconv.Itoa(pid), "environ"))
		if err != nil {
			continue
		}
		if environmentHas(raw, wanted) {
			found = append(found, pid)
		}
	}
	return found, nil
}

// environmentHas сверяет NUL-разделённые записи среды с точным набором.
// Пустая среда зомби совпадений не даёт, поэтому особый случай не нужен.
func environmentHas(raw []byte, wanted []string) bool {
	var present int
	for _, item := range bytes.Split(raw, []byte{0}) {
		if len(item) == 0 {
			continue
		}
		for _, want := range wanted {
			if string(item) == want {
				present++
			}
		}
	}
	return present == len(wanted)
}

// RunMarkers для запуска этапа: ровно те записи, которые движок передаёт
// дереву исполнителя в statusEnvironment. Попытка и этап вместе отделяют
// запуск этой попытки от исполнителей других попыток той же задачи.
func RunMarkers(task, attempt, stage string) []string {
	return []string{
		"FACTORY_RUN_TASK=t" + task,
		"FACTORY_RUN_ATTEMPT=" + attempt,
		"FACTORY_RUN_STAGE=" + stage,
	}
}

// StillRunningRecord подтверждает живого лидера по числам записи launcher-а.
// Boot подставляется текущий: запись прошлой загрузки живым лидером не считается.
func StillRunningRecord(pid, group, session int, start string) bool {
	boot, err := bootID()
	if err != nil {
		return false
	}
	return StillRunning(ProcessIdentity{
		PID: pid, PPID: pid, Group: group, Session: session, UID: os.Geteuid(),
		Start: strings.TrimSpace(start), Boot: boot,
	})
}
