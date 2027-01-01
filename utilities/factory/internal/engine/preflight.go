package engine

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strings"

	"grigdesk.local/tools/utilities/factory/internal/hooks"
	"grigdesk.local/tools/utilities/factory/internal/route"
	"grigdesk.local/tools/utilities/factory/internal/runner"
	"grigdesk.local/tools/utilities/factory/internal/state"
)

// admitRunners ждёт результат metadata до изменения реестра и выдачи прав на модель.
// Признак несовместимости попадает в журнал только из этой части запуска.
func (e *execution) admitRunners(ctx context.Context) (int, error) {
	if err := ctx.Err(); err != nil {
		return 130, err
	}
	stages, primary, err := e.preflightScope(ctx)
	if err != nil {
		return 78, err
	}
	if len(stages) == 0 {
		return 0, nil
	}
	if err := e.admitStageTests(ctx, stages); err != nil {
		if ctx.Err() != nil {
			return 130, ctx.Err()
		}
		writeRouteLog(e.request, err.Error())
		return 78, err
	}
	input, err := e.runnerAdmission(primary)
	if err != nil {
		return 78, fmt.Errorf("[FACTORY_ERROR=runner_preflight_failed]: %w", err)
	}
	preflight, err := e.runnerStageSelections(stages)
	if err != nil {
		return 78, err
	}
	ready, err := runner.Preflight(ctx, input, preflight)
	if ctx.Err() != nil {
		return 130, ctx.Err()
	}
	if err != nil {
		writeRouteLog(e.request, err.Error())
		if strings.HasPrefix(err.Error(), "[FACTORY_ERROR=runner_preflight_failed]") {
			return 78, err
		}
		return 1, err
	}
	e.runnerConfig, e.runnerReady = input.Config, ready
	return 0, nil
}

// admitStageTests проверяет все достижимые назначения до создания попытки и запуска исполнителей.
// Профиль подтверждает только описание. Контекст стенда выдаётся при зарегистрированном визите.
func (e *execution) admitStageTests(ctx context.Context, stages []route.AgentStage) error {
	routeID := e.attempt.RouteID
	if e.request.Mode == "start" {
		routeID = e.request.Route
	}

	e.stageSuites = make(map[string]hooks.TestSuite)
	for _, stage := range stages {
		node := e.findNode(stage.Node)
		policy, _ := node["policy"].(map[string]any)
		id, _ := policy["profileTests"].(string)
		if id == "" {
			continue
		}
		if e.workspace.Mode != "isolated" || node["executor"] != "agent" ||
			policy["filesystem"] != "state-only" || node["runKey"] != stage.Key {
			return fmt.Errorf("%s: набор %s требует изолированной задачи и агента state-only", stage.Key, id)
		}

		suite, err := hooks.DescribeStageTests(ctx, e.invoke, hooks.CommandInput{
			Task: e.request.Task, Route: routeID, Node: stage.Node, RunKey: stage.Key, CommandID: id,
		})
		if err != nil {
			return fmt.Errorf("%s: набор profileTests %s недоступен: %w", stage.Key, id, err)
		}
		e.stageSuites[stage.Node] = suite
	}
	return nil
}

// runnerStageSelections принимает сохранённые параметры до проверки доступности.
// Оба шага используют один снимок для точного узла, даже если run key повторяется.
func (e *execution) runnerStageSelections(stages []route.AgentStage) ([]runner.StageAdmission, error) {
	e.runnerSelections = make(map[string]state.StageRunnerSelection)
	preflight := make([]runner.StageAdmission, 0, len(stages))
	for _, stage := range stages {
		var selected state.StageRunnerSelection
		if e.request.Mode != "start" {
			var err error
			selected, err = e.request.Store.ReadStageRunnerSelection(e.attempt, stage.Node, stage.Key)
			if err != nil {
				return nil, err
			}
		}
		e.runnerSelections[stage.Node] = selected
		preflight = append(preflight, runner.StageAdmission{Key: stage.Key, Selection: selected})
	}
	return preflight, nil
}

// preflightScope опирается на pinned курсор возобновляемой попытки.
// Открытая квитанция восстанавливается в рамках того же lock до расчёта достижимости.
func (e execution) preflightScope(ctx context.Context) ([]route.AgentStage, string, error) {
	scoutStage := route.AgentStage{Node: "scout", Key: "SCOUT"}
	scout := e.bundle.Machine["bootstrap"] != "skip"
	if e.request.Mode == "start" {
		stages := e.bundle.AgentStages("")
		if scout {
			stages = append(stages, scoutStage)
		}
		return stages, e.request.Runner, nil
	}
	store, a := e.request.Store, e.attempt
	cursor, err := store.ReadStage(a.Task, a.ID)
	var stages []route.AgentStage
	if errors.Is(err, state.ErrStageAbsent) {
		stages = e.bundle.AgentStages("")
	} else {
		if err != nil && !errors.Is(err, state.ErrStagePending) {
			return nil, "", err
		}
		cursor, _, err = e.replay(ctx, "")
		if err != nil {
			return nil, "", err
		}
		if cursor.State != "stopped" {
			stages = e.bundle.AgentStages(cursor.CurrentNode)
		}
	}
	if scout {
		raw, _, err := store.AttemptArtifact(a, "bootstrap.json", nil, false)
		switch {
		case os.IsNotExist(err):
			stages = append(stages, scoutStage)
		case err != nil:
			return nil, "", err
		default:
			if err := e.checkScout(raw); err != nil {
				return nil, "", err
			}
		}
	}
	return stages, a.RunnerPrimaryOverride, nil
}
