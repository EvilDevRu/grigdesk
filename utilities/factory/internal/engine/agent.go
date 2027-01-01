package engine

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"time"

	"grigdesk.local/tools/utilities/factory/internal/hooks"
	"grigdesk.local/tools/utilities/factory/internal/host"
	"grigdesk.local/tools/utilities/factory/internal/route"
	"grigdesk.local/tools/utilities/factory/internal/runner"
	"grigdesk.local/tools/utilities/factory/internal/state"
)

// runAgent использует policy закреплённого узла и принимает только terminal из state.
// Ошибка хоста и результат проверки продукта попадают в разные ветви диспетчера.
func (e execution) runAgent(
	ctx context.Context, cursor state.StageSnapshot, node map[string]any, key string,
) (state.StageSnapshot, int, error) {
	policy, _ := node["policy"].(map[string]any)
	filesystem, _ := policy["filesystem"].(string)
	if filesystem == "transactional-write" {
		return e.runTransactionAgent(ctx, cursor, node, key)
	}
	// У каждого визита своя копия execution. Повтор провайдера сохраняет проверки этого визита,
	// возврат маршрута строит их заново по текущему дереву и действующему профилю.
	if rc, err := e.prepareAgentChecks(ctx, cursor, key); err != nil {
		return cursor, rc, err
	}
	prompt, err := e.agentPrompt(cursor, key)
	if err != nil {
		return cursor, 78, err
	}
	request, err := e.runnerRequest(ctx, cursor, node, key, prompt)
	if err != nil {
		return cursor, 78, err
	}
	visit, rc, err := e.beginAgentVisit(cursor, key)
	if err != nil {
		return cursor, rc, err
	}
	startedAt := time.Now()
	if e.checks.suite.ID != "" {
		// Только зарегистрированный визит вправе запустить проверку на стенде.
		// В частности, прежний незакрытый визит не должен породить новый вызов профиля.
		if rc, err := e.runStageTests(ctx, cursor, key); err != nil {
			if rc == 75 {
				return cursor, rc, errors.Join(err, e.markHumanHold(visit))
			}
			if failure := e.recordClosedAgent(visit, runner.DispatchResult{}, err, startedAt, false); failure != nil {
				return cursor, 75, errors.Join(err, failure)
			}
			return cursor, rc, err
		}
		request.Prompt = e.checks.prompt + "\n\n" + request.Prompt
	}
	var guardErr error
	if filesystem == "state-only" {
		before, after := e.workspaceGuard(ctx, nil)
		request.BeforeInvoke = before
		request.AfterInvoke = func(result runner.DispatchResult) error {
			guardErr = after(result)
			return guardErr
		}
	}
	e.traceRunner(visit, &request)
	result, err := e.dispatchAgent(ctx, request)
	if canCloseAgentRefusal(result, err) {
		rc, failure := e.finishAgentRefusal(visit, result, err, startedAt)
		return cursor, rc, failure
	}
	var timeout *host.ProcessTimeout
	if err != nil && guardErr == nil && result.OwnedTreeClosed &&
		(filesystem == "state-only" || errors.As(err, &timeout)) {
		if ctx.Err() != nil && request.AfterInvoke != nil {
			if guardErr := request.AfterInvoke(result); guardErr != nil {
				// Рабочее дерево изменилось во время остановки: движок жив и
				// осознанно передаёт исполнение человеку, помечая холд в lifecycle.
				if markErr := e.markHumanHold(visit); markErr != nil {
					return cursor, 75, errors.Join(guardErr, markErr)
				}
				return cursor, 75, guardErr
			}
		}
		if closeErr := e.recordClosedAgent(visit, result, err, startedAt, false); closeErr != nil {
			return cursor, 75, errors.Join(err, closeErr)
		}
	}
	if errors.Is(err, context.Canceled) {
		return cursor, 130, err
	}
	if err != nil {
		// Движок жив и осознанно передаёт незакрытое исполнение человеку.
		// Метка в lifecycle сохраняет это решение: resume по холду с меткой
		// отказывает и без проверки живости, как раньше.
		if markErr := e.markHumanHold(visit); markErr != nil {
			return cursor, 75, errors.Join(err, markErr)
		}
		return cursor, 75, err
	}
	reason, rc, err := e.checkAgentEvidence(ctx, cursor, key, &result)
	if rc == 130 && errors.Is(err, context.Canceled) {
		if closeErr := e.recordClosedAgent(visit, result, err, startedAt, true); closeErr != nil {
			return cursor, 75, errors.Join(err, closeErr)
		}
		if projectErr := e.project(
			state.ProjectionField{Key: key, Value: "pending"},
			state.ProjectionField{Key: key + "_COMMENT", Value: ""},
		); projectErr != nil {
			return cursor, 75, errors.Join(err, projectErr)
		}
	}
	if err != nil {
		return cursor, rc, err
	}
	return e.commitAgent(ctx, cursor, key, result, visit, reason)
}

// checkAgentEvidence принимает только сдачу завершившегося runner после файлового сторожа.
// Хостовый отказ получает собственную причину перехода, исходная сдача остаётся в истории запуска.
func (e execution) checkAgentEvidence(
	ctx context.Context, cursor state.StageSnapshot, key string, result *runner.DispatchResult,
) (string, int, error) {
	if err := e.checks.applyTests(result); err != nil {
		return "", 78, err
	}
	outcome := result.Terminal.Result
	if outcome != "done" && outcome != "skipped" {
		return "", 0, nil
	}
	if e.checks.allowed != "" {
		dir := e.request.Store.StateDir
		if err := route.ValidatePlanChecks(dir, e.attempt.Task, key, e.checks.allowed); err != nil {
			return rejectAgentEvidence(result, err.Error())
		}
	}
	var document *state.FrozenOutput
	var output route.StageOutput
	if result.Output != nil && outcome == "done" {
		if !result.Output.Match(e.request.Store, result.Run) {
			return "", 78, fmt.Errorf("выходной документ принадлежит другому запуску")
		}
		frozen, err := result.Output.Freeze()
		if err != nil {
			return rejectAgentEvidence(result, err.Error())
		}
		document, output = frozen, frozen.Target
		defer os.Remove(output.Path)
	}
	path, err := e.stageContext(cursor, key, output)
	if err != nil {
		return "", 78, err
	}
	defer os.Remove(path)
	rc, reason := hooks.RunNodeEvidence(ctx, e.attemptInvocation(), hooks.NodeEvidenceInput{
		Task: e.attempt.Task, Route: e.attempt.RouteID, Node: cursor.CurrentNode,
		RunKey: key, Outcome: outcome, RunID: result.Run.ID, ContextFile: path,
	})
	if rc == 130 && errors.Is(ctx.Err(), context.Canceled) {
		return "", rc, ctx.Err()
	}
	if rc == 78 && reason == "" {
		if document == nil {
			return "", 0, nil
		}
		reason = "для выходного документа отсутствует проверка профиля"
	}
	if rc != 0 {
		return rejectAgentEvidence(result, reason)
	}
	if document != nil {
		if err := ctx.Err(); err != nil {
			return "", 130, err
		}
		if err := document.Publish(); err != nil {
			return "", 78, fmt.Errorf("публикация документа этапа: %w", err)
		}
	}
	return "", 0, nil
}

// rejectAgentEvidence переводит ошибку документа или хука в один отказ хоста.
// Исходную сдачу исполнителя сохраняет запись запуска.
func rejectAgentEvidence(result *runner.DispatchResult, reason string) (string, int, error) {
	verdict, err := state.EncodeRunVerdict("failed", "human",
		[]string{"profile-evidence=Доверенная проверка профиля отклонила сдачу"}, false)
	if err != nil {
		return "", 78, err
	}
	result.Terminal.Result, result.Terminal.Verdict = "failed", verdict
	return state.EvidenceRejectionReason(reason), 0, nil
}

// dispatchAgent закрывает канал профиля до публикации результата визита.
// Один канал обслуживает повторы и смену провайдера внутри визита.
func (e execution) dispatchAgent(
	ctx context.Context, request runner.DispatchRequest,
) (runner.DispatchResult, error) {
	request.ReadAgentRules = func(ctx context.Context) ([]string, []string, error) {
		rules, err := hooks.ReadAgentRules(ctx, e.invoke, request.Stage)
		return rules.Allow, rules.Deny, err
	}
	if runtime.GOOS != "linux" {
		return runner.Dispatch(ctx, request)
	}
	control, err := hooks.OpenAgentControl(ctx, e.invoke, request.Task, request.Stage)
	if err != nil {
		return runner.DispatchResult{}, err
	}
	if control != nil {
		request.AgentControlDir = control.Directory
		if control.Codex {
			request.CodexShared = &runner.CodexSharedAccess{
				BrokerDir: control.Directory, ReadDirs: control.ReadDirs, WriteDirs: control.WriteDirs,
			}
		}
	}
	result, dispatchErr := runner.Dispatch(ctx, request)
	if control == nil {
		return result, dispatchErr
	}
	rc := result.RC
	if errors.Is(dispatchErr, context.Canceled) {
		rc = 130
	} else if rc == 0 && dispatchErr != nil {
		rc = 75
	}
	if err := control.Close(rc); err != nil {
		result.OwnedTreeClosed = false
		if dispatchErr != nil {
			return result, fmt.Errorf("%v: %w", dispatchErr, err)
		}
		return result, err
	}
	return result, dispatchErr
}

// agentPrompt рендерит закреплённый шаблон с функциями текущего визита.
// Временный контекст хранится в control только на время рендера.
// Указание человека при возврате приписывается последним блоком: черновик выше
// зовёт «продолжай с этого места», а человек мог вернуть узел ровно затем,
// чтобы с этого места свернуть. Ошибка чтения журнала останавливает запуск.
func (e execution) agentPrompt(cursor state.StageSnapshot, key string) (string, error) {
	return e.stagePrompt(cursor, key, route.StageOutput{})
}

// stagePrompt рендерит контекст заново после привязки документа к эпохе.
// Указания человека и блоки закреплённого маршрута проходят тот же путь.
func (e execution) stagePrompt(
	cursor state.StageSnapshot, key string, output route.StageOutput,
) (string, error) {
	contextFile, err := e.stageContext(cursor, key, output)
	if err != nil {
		return "", err
	}
	defer os.Remove(contextFile)
	prompt, err := route.RenderBundleFile(e.bundle, cursor.CurrentNode, contextFile)
	if err == nil && prompt == "" {
		err = fmt.Errorf("не получен prompt закреплённого узла")
	}
	if err != nil {
		return "", err
	}
	if e.checks.prompt != "" {
		prompt += "\n\n" + e.checks.prompt
	}
	note, err := e.request.Store.StageInstruction(e.attempt.Task, e.attempt.ID, cursor.CurrentNode)
	if err != nil {
		return "", fmt.Errorf("чтение указания при возврате: %w", err)
	}
	if note.Text != "" {
		prompt += "\n\n" + instructionBlock(note)
	}
	return prompt, nil
}

// instructionBlock сохраняет различие между поручением человека и выводом модели.
// Markdown-цитата держится, только пока префикс стоит в начале КАЖДОЙ строки,
// включая пустые: без него второй абзац выпадал из цитаты и читался как текст движка.
func instructionBlock(note state.StageNote) string {
	var quoted strings.Builder
	for _, line := range strings.Split(note.Text, "\n") {
		quoted.WriteString("> ")
		quoted.WriteString(line)
		quoted.WriteString("\n")
	}
	if note.Actor == state.ArbiterActor {
		return "---\n\n## Указание арбитра при возврате на этот узел\n\n" +
			"Арбитр принял решение автоматически. Проверь его по фактам задачи.\n\n" +
			quoted.String() +
			"Сохрани требования задачи, указания человека, обязательные проверки и границы доступа.\n" +
			"Если решение им противоречит, зафиксируй причину в результате этапа."
	}
	body := "---\n\n## Указание человека при возврате на этот узел\n\n" +
		"Узел не пришёл сюда сам: человек вернул на него курсор и оставил указание.\n\n" +
		quoted.String() +
		"Это главное в задании. Если оно расходится с черновиком предыдущего захода или с\n" +
		"отчётами прошлых узлов — прав человек, а расхождение назови в отчёте. Если указание\n" +
		"невыполнимо или неверно по фактам, не выполняй его молча и не выдумывай обход:\n" +
		"зафиксируй результат с объяснением, что именно не сходится."
	return strings.TrimSuffix(body, "\n")
}

// runnerRequest собирает параметры конкретного узла из пина маршрута и настроек сервера.
// Простой и потолок передаются только запуску агента по этому узлу.
func (e execution) runnerRequest(
	ctx context.Context, cursor state.StageSnapshot, node map[string]any, key, prompt string,
) (runner.DispatchRequest, error) {
	request, err := e.runnerAdmission(e.attempt.RunnerPrimaryOverride)
	if err != nil {
		return runner.DispatchRequest{}, err
	}
	policy, _ := node["policy"].(map[string]any)
	retry, _ := node["retry"].(map[string]any)
	filesystem, _ := policy["filesystem"].(string)
	class, _ := policy["timeoutClass"].(string)
	timeout, err := e.request.agentTimeouts(class, key)
	if err != nil {
		return runner.DispatchRequest{}, err
	}
	max, _ := strconv.Atoi(fmt.Sprint(retry["noResult"]))
	role := e.loopRole(cursor.CurrentNode)
	request.Store, request.Task, request.Attempt = e.request.Store, e.attempt.Task, e.attempt.ID
	request.Profile = e.attempt.Profile
	request.Node, request.Stage, request.Role, request.Prompt = cursor.CurrentNode, key, role, prompt
	request.Filesystem, request.Worktree = filesystem, e.invoke.Directory
	scope, problem := request.Store.ReadStageMetadataScope(e.attempt)
	request.MetadataScope = scope
	if problem != "" && e.request.Log != nil {
		fmt.Fprintln(e.request.Log, "metadata scope:", problem)
	}
	request.IdleTimeout, request.Ceiling = timeout.Idle, timeout.Ceiling
	request.NoResultRetries = max
	request.Shared = e.workspace.Mode == "shared"
	if filesystem == "workspace-write" && e.workspace.Mode == "isolated" {
		for _, repo := range e.workspace.Repositories {
			request.Worktrees = append(request.Worktrees, repo.Worktree)
		}
		output, err := hooks.StageOutputKey(ctx, e.invoke, e.attempt.Task,
			e.attempt.RouteID, cursor.CurrentNode, key)
		if err != nil {
			return request, err
		}
		if output != "" {
			request.PrepareOutput = func(id state.RunIdentity) (*state.RunOutput, string, error) {
				document, err := e.request.Store.NewRunOutput(id, output)
				if err != nil {
					return nil, "", err
				}
				prompt, err := e.stagePrompt(cursor, key, route.StageOutput{Key: output, Path: document.Path()})
				return document, prompt, err
			}
		}
	}
	request.Selection = e.runnerSelections[cursor.CurrentNode]
	request.ReadSelection = func() (state.StageRunnerSelection, error) {
		return e.request.Store.ReadStageRunnerSelection(e.attempt, cursor.CurrentNode, key)
	}
	browser, _ := policy["browser"].(string)
	request.Environment = append(append([]string{}, request.Environment...),
		"FACTORY_ROUTE_BROWSER_POLICY="+browser, "FACTORY_ROUTE_BROWSER_ROUTES_DIR="+e.attempt.RoutesDir)
	request.Environment = slices.DeleteFunc(request.Environment, func(entry string) bool {
		return strings.HasPrefix(entry, "FACTORY_STAGE_RESULT_CHECK=") ||
			strings.HasPrefix(entry, "FACTORY_PLAN_CHECKS=")
	})
	if e.checks.allowed != "" {
		request.Environment = append(request.Environment, "FACTORY_PLAN_CHECKS="+e.checks.allowed)
	}
	if check := hooks.StageResultCheck(ctx, e.invoke, request.Task, key); check != "" {
		request.Environment = append(request.Environment, "FACTORY_STAGE_RESULT_CHECK="+check)
	}
	request.Ready = e.runnerReady
	return request, nil
}

// runnerAdmission использует те же данные для metadata probe и запуска.
// Settings читаются один раз на запрос и передаются следующим узлам этого запуска.
func (e execution) runnerAdmission(primary string) (runner.DispatchRequest, error) {
	config := e.runnerConfig
	if config == nil {
		path := filepath.Join(filepath.Dir(e.request.ProfileFile), "runners.env")
		var err error
		config, err = hooks.RunnerConfig(path)
		if err != nil {
			return runner.DispatchRequest{}, err
		}
	}
	executable, err := os.Executable()
	if err != nil {
		return runner.DispatchRequest{}, err
	}
	home := runner.FactoryHome(e.request.Environment, executable)
	var scope []string
	access := environmentValue(e.request.Environment, "FACTORY_RUNNER_ACCESS_SCOPE")
	if _, providers, enabled := strings.Cut(access, ":"); enabled {
		scope = strings.Split(providers, ",")
	}
	return runner.DispatchRequest{Factory: executable, FactoryHome: home, Primary: primary,
		Config: config, Environment: e.request.Environment, AccessScope: scope}, nil
}

func (e execution) loopRole(node string) string {
	pair, _ := e.bundle.Machine["loop"].(map[string]any)
	for _, name := range []string{"lead", "worker"} {
		if pair[name] == node {
			return name
		}
	}
	return ""
}

// commitAgent записывает результат агентского узла через квитанцию перехода.
// Причина хостового исчерпания сохраняется вместе с результатом для повторной проекции.
func (e execution) commitAgent(
	ctx context.Context, cursor state.StageSnapshot, key string,
	result runner.DispatchResult, visit commandVisit, reason string,
) (state.StageSnapshot, int, error) {
	code, verdict := result.Terminal.Result, result.Terminal.Verdict
	if result.Classification == "exhausted" {
		code = "exhausted"
		reason = exhaustedReason(result)
	}
	if code == "" {
		return cursor, 78, fmt.Errorf("терминал агента не принят")
	}
	guard, err := e.guardFile(ctx)
	if err != nil {
		return cursor, 78, err
	}
	defer os.Remove(guard)
	limit, err := e.loopLimit()
	if err != nil {
		return cursor, 78, err
	}
	if reason == "" {
		comment := state.ProjectionField{Key: key + "_COMMENT", Value: result.Terminal.Comment}
		if err := e.project(comment); err != nil {
			return cursor, 78, err
		}
		reason = e.skippedReason(cursor.CurrentNode, code, result.Terminal.Comment)
	}
	a := e.attempt
	args := []string{
		a.Task, a.ID, cursor.CurrentNode, code, "0", verdict, "0", "0", "0", reason, strconv.FormatInt(limit, 10),
	}
	if err := e.request.Store.PreparePending(state.PendingRequest{
		Task: a.Task, Attempt: a.ID, Tree: guard, ExpectedHead: cursor.HeadEventHash,
		Sequence: cursor.Sequence, Args: args, Origin: visit.origin(),
	}); err != nil {
		return cursor, 78, err
	}
	return e.replay(ctx, guard)
}

// exhaustedReason переносит в durable результат последний класс до замены на exhausted.
// Счётчик отражает реальные запуски, потратившие бюджет отсутствующих результатов.
func exhaustedReason(result runner.DispatchResult) string {
	suffix := "последний — " + result.ExhaustedBy
	if result.NoResultAttempts == 0 {
		return state.ExhaustedReasonPrefix + suffix
	}

	count := result.NoResultAttempts
	unit := "заходов"
	if count%100 < 11 || count%100 > 14 {
		switch count % 10 {
		case 1:
			unit = "заход"
		case 2, 3, 4:
			unit = "захода"
		}
	}

	return fmt.Sprintf("%s%d %s без результата, %s", state.ExhaustedReasonPrefix, count, unit, suffix)
}

func environmentValue(env []string, name string) string {
	prefix := name + "="
	for i := len(env) - 1; i >= 0; i-- {
		if value, ok := strings.CutPrefix(env[i], prefix); ok {
			return value
		}
	}
	return ""
}

// canCloseAgentRefusal принимает только отказ с доказанным выходом запущенного дерева.
// При открытии канала провайдер ещё не запускался, поэтому достаточно закрытия моста.
func canCloseAgentRefusal(result runner.DispatchResult, err error) bool {
	var channel *hooks.AgentControlOpenError
	if errors.As(err, &channel) {
		return channel.RetrySafe
	}
	var selection *runner.SelectionPreflightError
	if errors.As(err, &selection) && selection.BeforeRun && !result.Run.Valid() {
		return true
	}
	declined := errors.Is(err, runner.ErrStageSpeedUnavailable) || errors.Is(err, runner.ErrStageOutputPreparation)
	return declined && (!result.Run.Valid() || result.OwnedTreeClosed)
}

// finishAgentRefusal закрывает визит без перехода курсора.
// Подтверждённый Stop при подготовке сохраняет обычный код отмены.
func (e execution) finishAgentRefusal(
	visit commandVisit, result runner.DispatchResult, err error, startedAt time.Time,
) (int, error) {
	if failure := e.recordClosedAgent(visit, result, err, startedAt, false); failure != nil {
		return 75, errors.Join(err, failure)
	}
	if errors.Is(err, context.Canceled) {
		return 130, err
	}
	return 75, err
}

// recordClosedAgent закрывает визит после отказа в запуске или остановки без результата этапа.
// Сдача до проверки доказательств остаётся предварительной и допускает повтор после Stop.
func (e execution) recordClosedAgent(
	visit commandVisit, result runner.DispatchResult, failure error, startedAt time.Time, awaitingEvidence bool,
) error {
	status, reason, reasonText := "failed", "process_exit", failure.Error()
	var timeout *host.ProcessTimeout
	switch {
	case errors.As(failure, &timeout):
		reason, reasonText = timeout.ReasonCode, timeout.Error()
	case errors.Is(failure, runner.ErrStageSpeedUnavailable):
		reason = "unavailable"
	case errors.Is(failure, context.Canceled):
		status, reason = "interrupted", "signal"
	}

	var runID, productOutcome, verdictHash any
	productSource := "none"
	if result.Run.Valid() {
		run, _, err := e.request.Store.ReadRun(result.Run)
		if err != nil {
			return err
		}
		if run.State != "active" {
			if timeout != nil {
				productOutcome, productSource = run.Result, "typed_verdict"
				if run.Verdict != "" {
					verdictHash = lifecycleDigest(run.Verdict)
				}
			} else if !awaitingEvidence {
				return nil
			}
		}
		runID = result.Run.ID
	}

	details := map[string]any{
		"status": status, "reasonCode": reason, "reasonTextSha256": lifecycleDigest(reasonText),
		"durationMs": time.Since(startedAt).Milliseconds(), "durationFidelity": "monotonic",
		"evidenceSha256": nil, "retryBudgetAfter": 0, "productOutcome": productOutcome,
		"productOutcomeSource": productSource, "productVerdictHash": verdictHash, "finalRunId": runID,
	}
	return e.appendLife(visit, "node_execution_finished", visit.executionSpan, details)
}

// beginAgentVisit защищает текущий узел от повтора поверх незавершённого выполнения.
// Повтор с тем же cursor допустим после подтверждённого закрытия процессом хоста
// либо после честного закрытия потерянного исполнения прежнего запуска.
func (e execution) beginAgentVisit(cursor state.StageSnapshot, key string) (commandVisit, int, error) {
	a := e.attempt
	visit := commandVisit{node: cursor.CurrentNode, key: key, ordinal: cursor.Sequence}
	history, err := e.request.Store.ReadLifecycle(a.Task, a.ID)
	if err != nil {
		return visit, 78, err
	}
	pin := false
	prior := make(map[string]bool)
	open := make(map[string]bool)
	started := make(map[string]state.LifecycleEvent)
	resumed := false
	pendingResult := false
	held := heldVisits(history)
	for _, event := range history {
		row := event.Data
		if row["kind"] == "route_selected" {
			pin = true
		}
		id, _ := row["nodeVisitId"].(string)
		if row["kind"] == "node_visit_started" && row["nodeId"] == cursor.CurrentNode {
			details, _ := row["details"].(map[string]any)
			if details["stageEventHash"] == cursor.HeadEventHash {
				prior[id] = true
			}
		}
		if !prior[id] {
			continue
		}
		execution, _ := row["nodeExecutionId"].(string)
		switch row["kind"] {
		case "node_execution_started":
			open[execution] = true
			started[execution] = event
			resumed = true
		case "node_execution_finished":
			details, _ := row["details"].(map[string]any)
			// Таймаут после принятого stage-result подтверждает закрытие дерева,
			// но не разрешает перезаписывать результат новым запуском без перехода.
			reason := details["reasonCode"]
			if (reason == host.RunnerIdleTimeout || reason == host.RunnerTimeoutCeiling) &&
				details["productOutcomeSource"] == "typed_verdict" {
				pendingResult = true
			}
			delete(open, execution)
		}
	}
	if pendingResult {
		return visit, 75, fmt.Errorf("результат предыдущего запуска уже записан, переход требует решения человека")
	}
	if len(open) != 0 {
		if rc, err := e.resolveOpenExecutions(visit, open, held, started); rc != 0 || err != nil {
			return visit, rc, err
		}
	}
	id, err := host.CurrentIdentity()
	if err != nil {
		return visit, 78, err
	}
	visit.boot, visit.session, visit.visit = id.Boot, lifeID("os"), lifeID("nv")
	visit.visitSpan, visit.executionSpan = lifeID("sp"), lifeID("sp")
	visit.execution = lifeID("ne")
	if !pin {
		if err := e.recordRouteSelected(visit); err != nil {
			return visit, 78, err
		}
	}
	if err := e.recordNodeVisit(visit, cursor); err != nil {
		return visit, 78, err
	}
	reason := "initial"
	if resumed {
		reason = "manual_resume"
	}
	details := map[string]any{
		"executionReason": reason, "retryOrdinal": 0, "retryBudgetBefore": 0, "executorKind": "agent",
	}
	if err := e.appendLife(visit, "node_execution_started", visit.executionSpan, details); err != nil {
		return visit, 78, err
	}
	writeRouteLog(e.request, fmt.Sprintf("узел %s: подготовка к исполнению", cursor.CurrentNode))
	return visit, 0, nil
}
