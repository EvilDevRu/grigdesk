package runner

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"regexp"
	"runtime"
	"time"

	"grigdesk.local/tools/utilities/factory/internal/host"
	"grigdesk.local/tools/utilities/factory/internal/state"
)

const usageClock = "2006-01-02T15:04:05.000Z"

var usageScope = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:@/+-]{0,159}$`)

// UsageAudit связывает нормализацию удержанного потока с доверенным визитом.
// Код движка владеет конвертом lifecycle, раннер подтверждает время и процесс.
type UsageAudit struct {
	Visit, Execution, Dispatch string
	Append                     func(state.RunIdentity, string, string, time.Time, map[string]any) (string, error)
}

type runUsage struct {
	run          Run
	node, helper string
	provider     string
	started      time.Time
	startedHash  string
	owner        host.ProcessIdentity
}

func (run Run) runUsage(provider string) *runUsage {
	if run.Usage == nil || (provider != "codex" && provider != "claude") ||
		(runtime.GOOS != "linux" && runtime.GOOS != "darwin") {
		return nil
	}
	configured := environmentMap(run.Environment)["NODE_BIN"]
	if configured == "" {
		configured, _ = exec.LookPath("node")
	}
	node, err := existingExecutable(configured)
	helper := providerHelper(run.FactoryHome, "factory-run-usage", "factoryRunUsage.mts")
	if err != nil || helper == "" {
		return nil
	}
	return &runUsage{run: run, node: node, helper: helper, provider: provider}
}

// requestedFamily возвращает имя семейства, когда модель запроса разрешена в точный id:
// lifecycle видит и запрос профиля, и факт запуска, не смешивая их.
func requestedFamily(run Run) any {
	if run.RequestedModel != "" && run.RequestedModel != run.Model {
		return run.RequestedModel
	}
	return nil
}

func (usage *runUsage) start(owner host.ProcessIdentity) error {
	usage.started, usage.owner = time.Now(), owner
	run := usage.run
	requested := run.RequestedModel
	if requested == "" {
		requested = run.Model
	}
	if requested == "" {
		requested = "default"
	}
	details := map[string]any{
		"candidateOrdinal": run.candidateOrdinal, "provider": usage.provider,
		"requestedModel": requested, "resolvedModel": optionalUsageText(run.Model),
		"effort": optionalUsageText(run.Effort), "family": requestedFamily(run), "runReason": run.usageReason,
		"providerSessionMode": "fresh", "invocationContractRevision": 1,
		"requestedProviderScope": nil, "parentUsageRef": nil, "reservationId": nil, "lineageGeneration": nil,
		"process": map[string]any{"pid": owner.PID, "processGroupId": owner.Group,
			"sessionId": owner.Session, "startTimeTicks": owner.Start},
		"launchBarrier": "held",
	}
	var err error
	usage.startedHash, err = run.Usage.Append(run.Identity, "runner_started", usage.span(), usage.started, details)
	return err
}

// finish сначала фиксирует наблюдённую границу использования, затем публикует
// неизменяемые байты и связанную запись. Provider не получает доступ к writer.
func (usage *runUsage) finish(parent context.Context, logs *runtimeLogs, result host.ProcessResult) error {
	if !result.OwnedTreeClosed || usage.startedHash == "" {
		return nil
	}
	run := usage.run
	ended := time.Now()
	ctx, cancel := context.WithTimeout(context.WithoutCancel(parent), 8*time.Second)
	defer cancel()
	document, output, normalizeErr := usage.normalize(ctx, logs, ended, result.RC == 0)
	if normalizeErr == nil && document.Scope != nil && usageScope.MatchString(*document.Scope) {
		details := map[string]any{"provider": usage.provider, "observedProviderScope": document.Scope,
			"invocationContractRevision": 1, "scopeMatch": "not_applicable", "scopeEvidenceSha256": document.Fingerprint.Hash}
		if _, err := run.Usage.Append(run.Identity, "runner_scope_bound", "", ended, details); err != nil {
			return err
		}
	}
	if err := usage.recordExit(ended, result); err != nil {
		return err
	}
	if normalizeErr != nil {
		return normalizeErr
	}
	if err := run.Store.PublishUsage(run.Identity.Task, run.Identity.Attempt, run.Identity.ID+".json", output); err != nil {
		return err
	}
	details := map[string]any{
		"documentSha256": fmt.Sprintf("%x", sha256.Sum256(output)), "documentSizeBytes": len(output),
		"source": document.Source, "completeness": document.Completeness,
		"checkpointHash": document.Checkpoint.Hash, "resumeEligible": document.ResumeEligible,
		"coverage": map[string]any{"linkCoverage": "exact", "acceptedSegmentCount": len(document.Segments),
			"rejectedSampleCount": 0, "diagnosticCodes": document.Diagnostics},
	}
	_, err := run.Usage.Append(run.Identity, "runner_usage_recorded", "", ended, details)
	if err != nil {
		return err
	}
	return document.mirror(logs, result.RC)
}

type runUsageDocument struct {
	Scope          *string           `json:"observedProviderScope"`
	Source         string            `json:"source"`
	Completeness   string            `json:"completeness"`
	ResumeEligible bool              `json:"resumeEligible"`
	Segments       []json.RawMessage `json:"usageSegments"`
	Diagnostics    []string          `json:"diagnostics"`
	Fingerprint    struct {
		Hash string `json:"sha256"`
	} `json:"sourceFingerprint"`
	Checkpoint struct {
		Hash *string `json:"checkpointHash"`
	} `json:"terminalCounterCheckpoint"`
	Tokens struct {
		UncachedInput, Output, CacheRead, CacheWrite5m, CacheWrite1h, CacheWriteUnknown string
	} `json:"tokenSummary"`
	Cost *struct {
		Amount string `json:"amount"`
	} `json:"providerReportedCost"`
}

func (document runUsageDocument) mirror(logs *runtimeLogs, rc int) error {
	complete := 0
	if document.Completeness == "complete" {
		complete = 1
	}
	data := fmt.Appendf(logs.meta, "RC=%d\nUSAGE_SCHEMA=2\nUSAGE_COMPLETE=%d\nMETA_COMPLETE=1\n", rc, complete)
	if complete == 1 || document.Completeness == "partial" {
		tokens := document.Tokens
		data = fmt.Appendf(data, "TOKENS_IN=%s\nTOKENS_OUT=%s\nTOKENS_CACHE_READ=%s\n"+
			"TOKENS_CACHE_WRITE_5M=%s\nTOKENS_CACHE_WRITE_1H=%s\nTOKENS_CACHE_WRITE_UNKNOWN=%s\n",
			tokens.UncachedInput, tokens.Output, tokens.CacheRead, tokens.CacheWrite5m, tokens.CacheWrite1h, tokens.CacheWriteUnknown)
		if document.Cost != nil {
			data = fmt.Appendf(data, "COST_USD=%s\n", document.Cost.Amount)
		}
	}
	return state.MirrorRunUsage(logs.root, data)
}

func (usage *runUsage) normalize(ctx context.Context, logs *runtimeLogs, end time.Time, complete bool) (runUsageDocument, []byte, error) {
	var document runUsageDocument
	run := usage.run
	dir, err := logs.root.Open(".")
	if err != nil {
		return document, nil, err
	}
	defer dir.Close()
	input, err := json.Marshal(map[string]any{
		"identity": map[string]any{"taskId": "t" + run.Identity.Task, "attemptId": run.Identity.Attempt,
			"nodeVisitId": run.Usage.Visit, "nodeExecutionId": run.Usage.Execution,
			"dispatchId": run.Usage.Dispatch, "runId": run.Identity.ID, "epoch": run.Identity.Epoch},
		"provider": usage.provider, "model": optionalUsageText(run.Model), "directory": run.Dir,
		"startedAt": usage.started.UTC().Format(usageClock), "finishedAt": end.UTC().Format(usageClock),
		"startedEventHash": usage.startedHash, "processComplete": complete,
	})
	if err != nil {
		return document, nil, err
	}
	result := host.RunProcess(ctx, host.Process{
		Path: usage.node, Args: []string{usage.helper, string(input)}, Dir: run.Dir,
		Files: []*os.File{logs.events, dir}, Limit: 2 * 1024 * 1024, Owned: true,
	})
	if result.RC != 0 || result.OutputOverflow || !result.OwnedTreeClosed || json.Unmarshal(result.Stdout, &document) != nil {
		return document, nil, fmt.Errorf("нормализация удержанного потока вернула код %d", result.RC)
	}
	return document, result.Stdout, nil
}

// recordExit фиксирует код остановки после подтверждённой очистки дерева.
// Причину таймаута хоста сохраняем даже после штатного завершения процесса по TERM.
func (usage *runUsage) recordExit(end time.Time, result host.ProcessResult) error {
	status, reason, class := "succeeded", "normal", "ok"
	processOutcome := "exited"
	var exitCode any = result.RC
	var reasonHash any
	if timeout, ok := result.Err.(*host.ProcessTimeout); ok {
		status, reason, class = "failed", timeout.ReasonCode, "timeout"
		processOutcome, exitCode = "timed_out", nil
		reasonHash = fmt.Sprintf("%x", sha256.Sum256([]byte(timeout.Error())))
	} else if result.RC != 0 {
		status, reason, class = "failed", "process_exit", "agent_failed"
		var exit *exec.ExitError
		if errors.As(result.Err, &exit) && exit.ExitCode() < 0 {
			processOutcome, exitCode = "signalled", nil
			if result.RC == 124 {
				processOutcome, reason, class = "timed_out", "timeout", "timeout"
			} else if result.RC == 130 {
				status, reason, class = "interrupted", "signal", "unknown"
			}
		}
	}
	proof, _ := json.Marshal([]any{usage.owner, usage.startedHash, end.UTC().Format(usageClock), result.RC})
	details := map[string]any{"status": status, "reasonCode": reason, "reasonTextSha256": reasonHash,
		"durationMs": end.Sub(usage.started).Milliseconds(), "durationFidelity": "monotonic", "evidenceSha256": nil,
		"resultClass": class, "processOutcome": processOutcome, "exitCode": exitCode, "signal": nil,
		"quiescedAt": end.UTC().Format(usageClock), "processSessionQuiesced": true,
		"quiescenceEvidenceSha256": fmt.Sprintf("%x", sha256.Sum256(proof)),
	}
	_, err := usage.run.Usage.Append(usage.run.Identity, "runner_finished", usage.span(), end, details)
	return err
}

func (usage *runUsage) span() string {
	digest := sha256.Sum256([]byte(usage.run.Usage.Dispatch + ":runner:" + usage.run.Identity.ID))
	return fmt.Sprintf("sp_%x", digest[:16])
}

func optionalUsageText(value string) any {
	if value == "" {
		return nil
	}
	return value
}
