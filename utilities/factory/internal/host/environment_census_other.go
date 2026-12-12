//go:build !linux

package host

import "errors"

// errCensusUnsupported отделяет платформы без /proc от ошибки перечисления.
// Вывод о живости на этих платформах опирается на записи runner-processes.
var errCensusUnsupported = errors.New("census: платформа не поддерживает перечисление среды")

// RunEnvironmentCensus недоступна вне Linux: вывода через перечисление среды нет.
func RunEnvironmentCensus([]string) ([]int, error) {
	return nil, errCensusUnsupported
}

// RunMarkers описывает записи среды запуска; на других платформах не используется.
func RunMarkers(task, attempt, stage string) []string {
	return []string{"FACTORY_RUN_TASK=t" + task, "FACTORY_RUN_ATTEMPT=" + attempt,
		"FACTORY_RUN_STAGE=" + stage}
}

// StillRunningRecord вне Unix опирается на платформенную StillRunning по identity.
func StillRunningRecord(pid, group, session int, start string) bool {
	return StillRunning(ProcessIdentity{PID: pid, Group: group, Session: session})
}
