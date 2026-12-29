package runner

import (
	"context"
	"errors"
	"slices"
	"strings"
)

// preflightFailureMarker сохраняет тип отказа, по которому сервер может один раз
// повторить resume. Для этого несовместимость должна объяснять каждый отказ.
func preflightFailureMarker(rc int, unavailable []string, incompatible map[string]bool) string {
	if rc == 0 {
		return ""
	}
	if rc != 1 || len(unavailable) == 0 {
		return "[FACTORY_ERROR=runner_preflight_failed]"
	}
	kind := "runner_preflight_incompatible"
	for _, name := range unavailable {
		if !incompatible[name] {
			kind = "runner_preflight_unavailable"
			break
		}
	}
	names := slices.Clone(unavailable)
	slices.Sort(names)
	names = slices.Compact(names)
	return "[FACTORY_ERROR=" + kind + " RUNNERS=" + strings.Join(names, ",") + "]"
}

var errProbeAccessScope = errors.New("доступ исполнителя не подготовлен для этого запуска")

var errProbeAccessMode = errors.New("режим доступа GLM отсутствует в окружении этапа")

// probeFailure переносит проверенную хостом причину из закрытого списка
// вместо сырого текста запуска, который мог содержать данные окружения.
type probeFailure string

func (reason probeFailure) Error() string { return string(reason) }

// providerProbeReason оставляет в диагностике только фиксированные значения.
// Вывод и аргументы внешнего процесса не становятся частью причины остановки.
func providerProbeReason(err error) string {
	var failure probeFailure
	switch {
	case errors.As(err, &failure):
		return string(failure)
	case errors.Is(err, errProbeAccessMode):
		return "access_mode"
	case errors.Is(err, context.DeadlineExceeded):
		return "timeout"
	default:
		return "metadata"
	}
}

// preflightFailureDetails дополняет прежний машинный маркер только для блокирующих
// цепочек. Пригодность резервного исполнителя по-прежнему определяется до этой ветки.
func preflightFailureDetails(unavailable []string, incompatible map[string]bool, failures map[string]string) string {
	marker := preflightFailureMarker(1, unavailable, incompatible)
	names := slices.Clone(unavailable)
	slices.Sort(names)
	var details []string
	for _, name := range slices.Compact(names) {
		if code := failures[name]; code != "" && !incompatible[name] {
			details = append(details, name+":"+code)
		}
	}
	if len(details) == 0 {
		return marker
	}
	return marker + " REASONS=" + strings.Join(details, ",")
}
