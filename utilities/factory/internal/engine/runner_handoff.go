package engine

import (
	"context"
	"fmt"
	"os"
	"slices"
	"strings"

	"grigdesk.local/tools/utilities/factory/internal/state"
)

// handoffRunner выполняется на сохранённом курсоре до открытия визита и вызова профиля.
// Новый участник получает доступ в следующем процессе, созданном сервером.
func (e execution) handoffRunner(ctx context.Context, cursor state.StageSnapshot, key string) (bool, error) {
	scope := environmentValue(e.request.Environment, "FACTORY_RUNNER_ACCESS_SCOPE")
	transport, _, enabled := strings.Cut(scope, ":")
	if !enabled {
		return false, nil
	}
	selected, err := e.request.Store.ReadStageRunnerSelection(e.attempt, cursor.CurrentNode, key)
	if err != nil {
		return false, err
	}
	input, err := e.runnerAdmission(e.attempt.RunnerPrimaryOverride)
	if err != nil {
		return false, err
	}
	input.Stage, input.Selection = key, selected
	available := input.AccessScope
	chain := input.ProviderChain()
	index := slices.IndexFunc(chain, func(id string) bool { return !slices.Contains(available, id) })
	if index < 0 {
		return false, nil
	}
	provider := chain[index]
	if err := ctx.Err(); err != nil {
		return false, err
	}
	if err := e.project(state.ProjectionField{Key: "STALLED_HUMAN", Value: "1"}); err != nil {
		return false, err
	}
	err = e.request.Store.QueueRunnerHandoff(e.attempt, cursor, key, provider, transport, os.Getpid())
	if err != nil {
		writeRouteLog(e.request, key+": runner_selection_unavailable — Не удалось сохранить смену исполнителя")
		return false, err
	}
	writeRouteLog(e.request, fmt.Sprintf("%s: runner_selection_unavailable — Подготавливается доступ для %s",
		key, provider))
	return true, nil
}

// checkRunnerHandoff сверяет снимок под блокировкой оркестратора до preflight и запуска.
// Если курсор сдвинулся, фоновое продолжение не может начать новый узел.
func (e execution) checkRunnerHandoff() error {
	expected := environmentValue(e.request.Environment, "FACTORY_RUNNER_HANDOFF_HEAD")
	if expected == "" {
		return nil
	}
	cursor, err := e.request.Store.ReadStage(e.attempt.Task, e.attempt.ID)
	if err != nil {
		return err
	}
	if e.request.Mode != "resume" || cursor.State != "ready" || cursor.HeadEventHash != expected {
		return fmt.Errorf("ожидаемый переход к новому исполнителю уже изменился: %w", state.ErrConflict)
	}
	return nil
}
