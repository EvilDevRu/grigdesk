package runner

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"grigdesk.local/tools/utilities/factory/internal/host"
	"grigdesk.local/tools/utilities/factory/internal/state"
)

type routePolicy struct {
	filesystem, sandbox string
	addDirs             []string
	browser, shared     bool
}

type usage struct {
	InputTokens, OutputTokens, CachedInputTokens, CacheWriteInputTokens int64
	Fanout                                                              int
}

type Outcome struct {
	Classification, LimitUntil string
	RC                         int
	OwnedTreeClosed            bool
	Usage                      usage
	Terminal                   state.RunSnapshot
}

type AdapterError struct {
	Code    int
	Marker  string
	Detail  string
	Restart *state.StageRunnerRestart
	Err     error
}

func (e *AdapterError) Error() string {
	return strings.TrimSpace(fmt.Sprintf("runner rc=%d %s %s", e.Code, e.Marker, e.Detail))
}

func (e *AdapterError) Unwrap() error {
	return e.Err
}

type Run struct {
	Store                                                   state.Store
	Output                                                  *state.RunOutput
	Identity                                                state.RunIdentity
	Node                                                    string
	Dir, Worktree, Factory, FactoryHome                     string
	Worktrees                                               []string
	Model, RequestedModel, Effort, Version, ExpectedVersion string
	Speed, SpeedWarning                                     string
	Wrapper, RuntimeHome, Binary                            string
	ExpectedIdentity, RuntimeIdentity, CacheDirectory       string
	Environment                                             []string
	External                                                *externalCLI
	CodexShared                                             *CodexSharedAccess
	AgentControlDir                                         string
	ReadAgentRules                                          func(context.Context) ([]string, []string, error)
	Timeout                                                 time.Duration
	IdleTimeout, Ceiling                                    time.Duration
	Capability                                              string
	ConfirmRestart                                          func(state.RunIdentity) error
	RecordRestart                                           func(state.RunIdentity, state.StageRunnerRestart, bool) error
	Usage                                                   *UsageAudit
	candidateOrdinal                                        int
	usageReason                                             string
	context                                                 context.Context
}

type invocation struct {
	path, cwd        string
	args             []string
	stdin            io.Reader
	env              []string
	deferred         bool
	wireHome         string
	configureBrowser func(context.Context, *host.ProcessLaunch, *browserScope) error
	captureLogs      func(*runtimeLogs) error
	finishLogs       func(*runtimeLogs, host.ProcessResult, *AdapterError)
}

// invoke создаёт verified meta и направляет stderr CLI в run.Dir/stderr.log.
// Обе операции принадлежат хосту и предшествуют запуску внешней команды.
func (run Run) invoke(provider string, call invocation) (result host.ProcessResult, failure *AdapterError) {
	if err := run.checkPhysical(call); err != nil {
		return host.ProcessResult{}, adapterError(4, err.Error())
	}
	wrapped := run.External != nil && call.path == run.External.Bin
	call.path, call.args = run.External.command(call.path, call.args)
	logs, err := run.openLogs(provider)
	if err != nil {
		return host.ProcessResult{}, adapterError(78, err.Error())
	}
	defer logs.close()
	env, token, err := run.statusEnvironment(provider, call.deferred || runtime.GOOS == "windows")
	if err != nil {
		return host.ProcessResult{}, adapterError(78, err.Error())
	}
	files := []*os.File(nil)
	if token != nil {
		defer token.Close()
		files = []*os.File{nil, nil, nil, nil, token}
	}
	env = append(run.External.withEnvironment(env), call.env...)
	if runtime.GOOS == "darwin" && wrapped && call.deferred {
		// The trusted lease helper reads ownership before launching the CLI.
		env = append(env, "FACTORY_CONTROL_ROOT="+run.Store.ControlDir)
	}
	ctx := run.context
	if ctx == nil {
		ctx = context.Background()
	}
	browser, err := run.prepareBrowser(provider, call.deferred)
	if err != nil {
		return host.ProcessResult{}, adapterError(79, err.Error())
	}
	processCtx, finishWatch := run.watchRestart(ctx)
	defer finishWatch()
	audit := run.runUsage(provider)
	var unregister func() error
	var browserErr, ownerErr error
	var beforePermit func(*host.ProcessLaunch) error
	confirmRestart := func() error {
		if run.ConfirmRestart != nil {
			ownerErr = run.ConfirmRestart(run.Identity)
		}
		return ownerErr
	}
	stdin := call.stdin
	var promptWriter *os.File
	if browser != nil && provider == "codex" {
		reader, writer, err := os.Pipe()
		if err != nil {
			browser.close()
			return host.ProcessResult{}, adapterError(79, err.Error())
		}
		defer reader.Close()
		defer writer.Close()
		stdin, promptWriter = reader, writer
	}
	if browser != nil {
		defer browser.close()
		beforePermit = func(launch *host.ProcessLaunch) error {
			browser.applyPermit(launch)
			if call.configureBrowser != nil {
				browserErr = call.configureBrowser(processCtx, launch, browser)
				if browserErr != nil {
					return browserErr
				}
			}
			if err := confirmRestart(); err != nil {
				return err
			}
			if promptWriter != nil {
				go browser.writePrompt(promptWriter, call.stdin)
			}
			return nil
		}
	}
	recordOwner := func(owner host.TreeOwner) error {
		if run.Node != "" {
			unregister, ownerErr = run.Store.PublishStageRunnerProcess(
				run.Identity, run.Node, provider, run.Model, run.Effort, run.Speed, run.SpeedWarning, owner.Leader,
			)
			if ownerErr != nil {
				return ownerErr
			}
		}
		if audit != nil {
			if ownerErr = audit.start(owner.Leader); ownerErr != nil {
				return ownerErr
			}
		}
		if browser != nil {
			browserErr = browser.start(processCtx, owner)
			return browserErr
		}
		return confirmRestart()
	}
	var destination io.Writer = logs.events
	var wire *kimiWire
	if call.wireHome != "" {
		wire = startKimiWire(destination, call.wireHome)
		destination = wire
	}
	stopProgress := func() {}
	if call.deferred {
		stopProgress = run.watchStatusProgress(processCtx)
	}
	result = host.RunProcess(processCtx, host.Process{
		Path: call.path, Args: call.args, Dir: call.cwd, Env: env, Files: files,
		Stdin: stdin, StdoutSink: destination, StderrSink: logs.stderr,
		Timeout: run.Timeout, IdleTimeout: run.IdleTimeout, Ceiling: run.Ceiling,
		ActivityLogs: []*os.File{logs.events, logs.stderr}, Limit: 128 * 1024, Owned: true,
		RecordOwner: recordOwner, BeforePermit: beforePermit,
	})
	stopProgress()
	if call.finishLogs != nil && result.OwnedTreeClosed {
		defer func() { call.finishLogs(logs, result, failure) }()
	}
	// На Darwin запись нужна серверу для владения сессией после сбоя оркестратора.
	if unregister != nil && (runtime.GOOS != "darwin" || result.OwnedTreeClosed) {
		defer func() { _ = unregister() }()
	}
	if wire != nil {
		wire.close()
	}
	if ownerErr != nil {
		return result, adapterError(78, ownerErr.Error())
	}
	if browserErr != nil {
		return result, adapterError(79, browserErr.Error())
	}
	logs.finishDebug(run.debugResolution(), result.RC)
	if err := errors.Join(logs.events.Sync(), logs.stderr.Sync()); err != nil {
		return result, adapterError(74, "не удалось сохранить потоки запуска")
	}
	if audit != nil {
		if err := audit.finish(ctx, logs, result); err != nil {
			_, _ = fmt.Fprintln(logs.stderr, "factory: журнал потребления:", err)
		}
	}
	if result.OwnedTreeClosed {
		restart, err := run.Store.PendingStageRunnerRestart(run.Identity)
		if err != nil {
			return result, adapterError(78, err.Error())
		}
		if restart != nil {
			if ctx.Err() != nil {
				err := run.Store.AdvanceStageRunnerRestart(run.Identity, *restart, "failed", "Прогон остановлен.")
				if err != nil {
					return result, adapterError(78, err.Error())
				}
			} else {
				if err := run.recordRestart(*restart); err != nil {
					return result, adapterError(78, err.Error())
				}
				return result, &AdapterError{Code: 130, Detail: "запрошен перезапуск этапа", Restart: restart}
			}
		}
		if call.captureLogs != nil {
			if err := call.captureLogs(logs); err != nil {
				return result, adapterError(74, err.Error())
			}
		}
	}
	if call.deferred && result.RC == 0 {
		if rc, err := run.Store.ConsumeStatusRequests(run.Identity, run.Capability); err != nil {
			return result, adapterError(rc, err.Error())
		}
	}
	return result, nil
}

// watchStatusProgress применяет промежуточные заявки, пока действует та же эпоха.
// Join отделяет единственного читателя промежуточных заявок от финального прохода.
func (run Run) watchStatusProgress(ctx context.Context) func() {
	ctx, cancel := context.WithCancel(ctx)
	done := make(chan struct{})
	go func() {
		defer close(done)
		ticker := time.NewTicker(300 * time.Millisecond)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				// Занятый lock или уже закрытая эпоха не останавливают владельца.
				_, _ = run.Store.ConsumeStatusProgress(run.Identity, run.Capability)
			}
		}
	}()
	return func() {
		cancel()
		<-done
	}
}

func (run Run) checkPhysical(call invocation) error {
	if !run.Identity.Valid() || run.Capability == "" || !filepath.IsAbs(call.path) ||
		!filepath.IsAbs(run.Dir) || filepath.Clean(run.Dir) != run.Dir || !filepath.IsAbs(call.cwd) {
		return fmt.Errorf("нужны физические пути и exact capability запуска")
	}
	for _, path := range []string{run.Dir, call.cwd, call.path} {
		physical, err := filepath.EvalSymlinks(path)
		if err != nil || path != physical {
			return fmt.Errorf("недопустимый путь запуска")
		}
	}
	return nil
}

type runtimeLogs struct {
	root           *os.Root
	events, stderr *os.File
	trace          *os.File
	debug          state.DebugResolution
	meta           []byte
}

func (run Run) openLogs(provider string) (*runtimeLogs, error) {
	if !knownProvider(provider) {
		return nil, fmt.Errorf("провайдер отсутствует в реестре")
	}
	root, err := os.OpenRoot(run.Dir)
	if err != nil {
		return nil, err
	}
	logs := &runtimeLogs{root: root, debug: run.debugResolution()}
	logs.meta = fmt.Appendf(nil, "SOURCE=runtime\nRUNNER=%s\nRUN_ID=%s\nEPOCH=%d\nDEBUG_LEVEL=%s\nDEBUG_SOURCE=%s\n",
		provider, run.Identity.ID, run.Identity.Epoch, logs.debug.Level, logs.debug.Source)
	file, err := host.OpenAt(root, "meta.env", os.O_WRONLY|os.O_EXCL|os.O_CREATE, 0600, 0)
	if err != nil {
		logs.close()
		return nil, err
	}
	_, writeErr := file.Write(logs.meta)
	if err := errors.Join(writeErr, file.Sync(), file.Close()); err != nil {
		logs.close()
		return nil, err
	}
	flags := os.O_RDWR | os.O_APPEND | os.O_EXCL | os.O_CREATE
	logs.events, err = host.OpenAt(root, "events.jsonl", flags, 0600, 0)
	if err == nil {
		logs.stderr, err = host.OpenAt(root, "stderr.log", flags, 0600, 0)
	}
	if err != nil {
		logs.close()
		return nil, err
	}
	if run.SpeedWarning == "profile_speed_unavailable" {
		if _, err := fmt.Fprintln(logs.stderr,
			"Режим скорости из профиля недоступен. Узел запущен на обычной скорости."); err != nil {
			logs.close()
			return nil, err
		}
	}
	if logs.debug.Level != "off" {
		logs.openTrace()
		logs.traceEvent("debug_started", map[string]string{
			"level": logs.debug.Level, "source": logs.debug.Source, "partial": "0",
		})
	}
	return logs, nil
}

func (logs *runtimeLogs) close() {
	if logs.events != nil {
		logs.events.Close()
	}
	if logs.stderr != nil {
		logs.stderr.Close()
	}
	if logs.trace != nil {
		logs.trace.Close()
	}
	logs.root.Close()
}

// statusEnvironment передаёт scope выбранного запуска и закрывает административные переменные.
// Для deferred транспорт получает writable state, секрет остаётся у хоста.
func (run Run) statusEnvironment(provider string, deferred bool) ([]string, *os.File, error) {
	id := run.Identity
	env := providerEnvironment(provider, run.Environment)
	env = append(env,
		"FACTORY_RUN_TASK="+id.Task, "FACTORY_RUN_STAGE="+id.Stage,
		"FACTORY_RUN_ID="+id.ID, "FACTORY_RUN_ATTEMPT="+id.Attempt,
		"FACTORY_RUN_EPOCH="+strconv.FormatUint(id.Epoch, 10),
		"FACTORY_STATE="+run.Store.StateDir, "STATE_DIR="+run.Store.StateDir,
		"FACTORY_STATUS_ENGINE_PROTOCOL=go-v1", "FACTORY_STATUS_BIN="+run.Factory,
		"FACTORY_STATUS_ENGINE_HOME="+run.FactoryHome, "FACTORY_LOOP_ROLE="+id.LoopRole,
	)
	if run.Output != nil {
		env = append(env, "FACTORY_STAGE_OUTPUT="+run.Output.Path())
	}
	if check := environmentMap(run.Environment)["FACTORY_STAGE_RESULT_CHECK"]; check != "" {
		env = append(env, "FACTORY_STAGE_RESULT_CHECK="+check)
	}
	if checks := environmentMap(run.Environment)["FACTORY_PLAN_CHECKS"]; checks != "" {
		env = append(env, "FACTORY_PLAN_CHECKS="+checks)
	}
	if deferred {
		dir := run.Store.StatusRequestDir(id)
		if err := os.Mkdir(dir, 0700); err != nil {
			return nil, nil, err
		}
		env = append(env, "FACTORY_STATUS_MODE=request", "FACTORY_STATUS_REQUEST_DIR="+dir)
		if provider == "glm" && runtime.GOOS == "linux" {
			env = append(env, "FACTORY_CONTROL_ROOT="+run.Store.ControlDir, "FACTORY_RUN_NODE="+run.Node)
			if data := environmentMap(run.Environment)["GRIGDESK_HOME"]; data != "" {
				env = append(env, "GRIGDESK_HOME="+data)
			}
		}
		return env, nil, nil
	}
	token, err := capabilityFile(run.Store.ControlDir, run.Capability)
	if err != nil {
		return nil, nil, err
	}
	return append(env, "FACTORY_STATUS_FD=7", "FACTORY_CONTROL_ROOT="+run.Store.ControlDir), token, nil
}

func capabilityFile(control, secret string) (*os.File, error) {
	file, err := os.CreateTemp(control, ".status-capability-")
	if err != nil {
		return nil, err
	}
	path := file.Name()
	defer os.Remove(path)
	if _, err := file.WriteString(secret + "\n"); err != nil {
		file.Close()
		return nil, err
	}
	file.Close()
	return os.Open(path)
}

// providerEnvironment ограничивает inheritance конкретным провайдером.
// Назначения среды из descriptor добавляются отдельно после этого списка.
func providerEnvironment(provider string, env []string) []string {
	result := make([]string, 0, len(env))
	prefix := strings.ToUpper(provider) + "_"
	qwenKeys := ""
	if provider == "qwen" {
		qwenKeys = "," + environmentMap(env)["FACTORY_QWEN_CREDENTIAL_NAMES"] + ","
	}
	for _, entry := range env {
		key, _, _ := strings.Cut(entry, "=")
		if key == "GRIGDESK_GLM_ROUTE_KEY" {
			continue
		}
		if systemRunnerEnv(key) || strings.HasPrefix(key, prefix) ||
			strings.HasPrefix(key, "GRIGDESK_"+prefix) ||
			(provider == "qwen" && (key == "DASHSCOPE_API_KEY" || strings.Contains(qwenKeys, ","+key+","))) ||
			(provider == "glm" && (key == "ZAI_API_KEY" || key == "ZAI_CODING_API_KEY")) ||
			(provider == "claude" && strings.HasPrefix(key, "ANTHROPIC_")) ||
			(provider == "codex" && strings.HasPrefix(key, "OPENAI_")) {
			result = append(result, entry)
		}
	}
	return result
}

func systemRunnerEnv(key string) bool {
	if runtime.GOOS == "windows" {
		key = strings.ToUpper(key)
		switch key {
		case "SYSTEMROOT", "WINDIR", "APPDATA", "LOCALAPPDATA", "USERPROFILE", "TEMP", "TMP", "PATHEXT", "COMSPEC":
			return true
		}
	}
	switch key {
	case "PATH", "HOME", "SHELL", "LANG", "LC_ALL", "TZ", "TMPDIR", "FACTORY_HOME", "FACTORY_FORBID_LIVE",
		"XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "GRIGDESK_RUNTIME_ROOT",
		"FACTORY_DARWIN_PROCESS_HELPER", "FACTORY_DARWIN_PROCESS_HELPER_SHA256":
		return true
	default:
		return false
	}
}

func adapterError(code int, detail string) *AdapterError {
	return &AdapterError{Code: code, Detail: detail}
}

// terminal сохраняет подтверждённую хостом причину остановки раньше классификации CLI.
// При штатном выходе терминал принимается только из авторитетной записи запуска.
func (run Run) terminal(result host.ProcessResult, class string) (Outcome, *AdapterError) {
	outcome := Outcome{Classification: class, RC: result.RC, OwnedTreeClosed: result.OwnedTreeClosed}
	if timeout, ok := result.Err.(*host.ProcessTimeout); ok {
		outcome.Classification = "timeout"
		return outcome, &AdapterError{Code: result.RC, Detail: timeout.Error(), Err: timeout}
	}
	if result.RC != 0 {
		return outcome, adapterError(result.RC, "CLI вернул ошибку")
	}
	observed, rc, err := run.Store.ReadRun(run.Identity)
	if err != nil {
		return outcome, adapterError(rc, err.Error())
	}
	if observed.State != "committed" {
		outcome.Classification, outcome.RC = "no_result", 76
		return outcome, adapterError(76, "CLI вышел без stage-result")
	}
	outcome.Terminal = observed
	return outcome, nil
}

var providerIDs = []string{"claude", "codex", "deepseek", "glm", "kimi", "minimax", "qwen"}

func knownProvider(name string) bool {
	for _, id := range providerIDs {
		if name == id {
			return true
		}
	}
	return false
}
