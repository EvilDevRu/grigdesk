package runner

import (
	"bytes"
	"context"
	"encoding/json"
	"encoding/json/jsontext"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"

	"grigdesk.local/tools/utilities/factory/internal/host"
	"grigdesk.local/tools/utilities/factory/internal/state"
)

// resolveMinimaxModel сверяет даже EXACT с закреплённым каталогом mcode.
// Ошибка пары до выдачи эпохи позволяет выбрать следующего исполнителя цепочки.
func resolveMinimaxModel(ctx context.Context, req DispatchRequest, candidate *Candidate) error {
	models, err := stageModels(ctx, req, *candidate, false)
	if err != nil {
		return err
	}
	if candidate.Model == "" {
		candidate.Model = DefaultCatalogModel(models)
	}
	for _, model := range models {
		if model.ID == candidate.Model && slices.Contains(model.Efforts, candidate.Effort) {
			candidate.Run.Model = candidate.Model
			return nil
		}
	}
	return fmt.Errorf("%w: MiniMax Code не поддерживает выбранную модель или усилие", ErrStageModelsUnavailable)
}

// runMinimaxAdapter поднимает доверенную обёртку в сессии Go. Модель и команды
// разделены в ней двумя песочницами, а сдачу подтверждает только writer движка.
func runMinimaxAdapter(run Run, node string, policy routePolicy, prompt string) (Outcome, *AdapterError) {
	// На transactional-write checkpoint и восстановлением владеет движок.
	if policy.filesystem == "transactional-write" {
		policy.filesystem = "workspace-write"
	}
	if err := checkWrapperPolicy(policy, ""); err != nil {
		return Outcome{RC: err.Code}, err
	}
	roots := []string{run.Worktree, run.Store.StateDir}
	private := []string{run.Store.ControlDir}
	if run.AgentControlDir != "" {
		private = append(private, run.AgentControlDir)
	}
	if !slices.Contains([]string{"linux", "darwin", "windows"}, runtime.GOOS) ||
		!physicalRunnerDirectory(run.Worktree) ||
		!physicalRunnerDirectory(run.Store.StateDir) || runnerPathsOverlap(run.Worktree, run.Store.StateDir) ||
		runnerRootSetsOverlap(roots, private) {
		return Outcome{RC: 4}, adapterError(4, "MiniMax Code требует отдельных физических каталогов")
	}
	call, err := prepareACPWrapper(run, node, "minimax", policy.filesystem, prompt, []string{
		"GRIGDESK_MINIMAX_WORKTREE=" + run.Worktree,
	})
	if err != nil {
		return Outcome{RC: err.Code}, err
	}
	var outcome Outcome
	var terminalErr *AdapterError
	call.finishLogs = func(logs *runtimeLogs, result host.ProcessResult, failure *AdapterError) {
		raw, _ := logs.readRetained("events.jsonl", logs.events, 4*1024*1024)
		if failure == nil {
			outcome, terminalErr = run.minimaxTerminal(result, raw)
		} else {
			outcome = Outcome{RC: failure.Code, Classification: "unknown", OwnedTreeClosed: true}
			if failure.Restart != nil {
				outcome.Classification = "manual_switch"
			}
		}
		if err := run.mirrorMinimax(logs, raw, outcome.RC, outcome.Classification); err != nil {
			_, _ = fmt.Fprintln(logs.stderr, "factory: метаданные MiniMax не сохранены")
		}
	}
	result, err := run.invoke("minimax", call)
	if err != nil {
		return Outcome{RC: err.Code, OwnedTreeClosed: result.OwnedTreeClosed}, err
	}
	if !result.OwnedTreeClosed {
		return Outcome{RC: 78}, adapterError(78, "не подтверждено завершение MiniMax Code")
	}
	return outcome, terminalErr
}

// providerExecutable оставляет прямой запуск только для настоящего исполняемого файла.
// Исключение Windows — физический npm entry MiniMax, передаваемый Node лишь как аргумент.
func providerExecutable(provider, file string) (string, error) {
	if runtime.GOOS != "windows" || provider != "minimax" {
		return existingExecutable(file)
	}
	const suffix = "/node_modules/@minimax-ai/code/cli.js"
	if !filepath.IsAbs(file) || filepath.Clean(file) != file ||
		!strings.HasSuffix(filepath.ToSlash(file), suffix) {
		return "", fmt.Errorf("нужен физический npm entry MiniMax Code")
	}
	physical, err := filepath.EvalSymlinks(file)
	if err != nil || physical != file {
		return "", fmt.Errorf("некорректный путь к MiniMax Code")
	}
	info, err := os.Lstat(file)
	if err != nil || !info.Mode().IsRegular() {
		return "", fmt.Errorf("npm entry MiniMax недоступен")
	}
	return file, nil
}

// minimaxTerminal подтверждает сдачу после обработки заявок хостом. Потеря
// квитанции уже после работы модели не допускает даже обычный повтор no_result.
func (run Run) minimaxTerminal(result host.ProcessResult, raw []byte) (Outcome, *AdapterError) {
	outcome, failure := run.terminal(result, minimaxClass(result.RC, raw))
	if failure != nil && result.RC == 0 {
		outcome.Classification = "unknown"
		outcome.RC = failure.Code
	}
	return outcome, failure
}

// minimaxFailureCode читает одно служебное событие. Поля и типы должны быть
// однозначны, а посторонний текст и сообщения самой модели не разбираются.
func minimaxFailureCode(rc int, raw []byte) string {
	var marker struct{ Event, Code, Phase string }
	if !jsontext.Value(raw).IsValid() || json.Unmarshal(raw, &marker) != nil || marker.Event != "wrapper_error" {
		return ""
	}
	if rc == 77 && marker.Phase == "pre_prompt" && marker.Code == "auth_required" {
		return "login"
	}
	if rc == 1 {
		switch marker.Code {
		case "minimax_acp_protocol_mismatch":
			return "version"
		case "minimax_sandbox_unavailable":
			return "sandbox"
		}
	}
	return ""
}

// minimaxClass разрешает резерв по единственной записи об отказе входа до prompt.
// Ни сырой вывод mcode, ни простой код выхода, ни потеря ответа этого права не дают.
func minimaxClass(rc int, raw []byte) string {
	if rc == 77 && minimaxFailureCode(rc, raw) == "login" {
		return "provider_unavailable"
	}
	return processClass(rc)
}

// mirrorMinimax заполняет диагностику карточки. ACP даёт только пару счётчиков,
// поэтому используем частичный формат без выдуманной цены или нулей кэша.
func (run Run) mirrorMinimax(logs *runtimeLogs, raw []byte, rc int, class string) error {
	data := fmt.Appendf(logs.meta, "SCHEMA=1\nMODEL=%s\nEFFORT=%s\nROUTE_REASON=%s\n"+
		"RESULT_CLASS=%s\nRC=%d\nMETA_COMPLETE=1\n", run.Model, run.Effort, run.usageReason, class, rc)
	var row struct {
		Event string
		Usage struct{ InputTokens, OutputTokens *uint64 }
	}
	raw = bytes.TrimSpace(raw)
	last := raw[bytes.LastIndexByte(raw, '\n')+1:]
	if rc == 0 && json.Unmarshal(last, &row) == nil && row.Event == "result" &&
		row.Usage.InputTokens != nil && row.Usage.OutputTokens != nil {
		data = fmt.Appendf(data, "TOKENS_IN=%d\nTOKENS_OUT=%d\n", *row.Usage.InputTokens, *row.Usage.OutputTokens)
	}
	return state.MirrorRunUsage(logs.root, data)
}
