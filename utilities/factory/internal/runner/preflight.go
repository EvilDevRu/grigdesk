package runner

import (
	"context"
	"encoding/json"
	"encoding/json/jsontext"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"time"

	"grigdesk.local/tools/utilities/factory/internal/host"
	"grigdesk.local/tools/utilities/factory/internal/state"
)

type StageAdmission struct {
	Key       string
	Selection state.StageRunnerSelection
}

// Preflight снимает один свежий metadata-снимок для нужных цепочек узлов.
// Результат переносится в dispatcher; одной готовой позиции хватает на цепочку.
func Preflight(ctx context.Context, input DispatchRequest, stages []StageAdmission) (map[string]bool, error) {
	ready, incompatible := make(map[string]bool), make(map[string]bool)
	failures := make(map[string]string)
	var unavailable []string
	for _, stage := range stages {
		input.Stage, input.Selection = stage.Key, stage.Selection
		chain := input.ProviderChain()
		if len(chain) == 0 {
			return nil, errors.New(preflightFailureMarker(78, nil, nil))
		}
		launchable := false
		for _, id := range chain {
			if !knownProvider(id) {
				return nil, errors.New(preflightFailureMarker(78, nil, nil))
			}
			if _, seen := ready[id]; !seen {
				candidate, err := prepareCandidate(input, id)
				if errors.Is(err, errProbeAccessScope) {
					failures[id] = "access_scope"
				} else if err != nil {
					failures[id] = "cli"
				} else if err = probeProvider(ctx, candidate); err != nil {
					failures[id] = providerProbeReason(err)
				}
				ready[id] = err == nil
				var probeError *AdapterError
				incompatible[id] = errors.As(err, &probeError) &&
					probeError.Code == 4 && probeError.Marker == "RUNNER_SUPPLY_INCOMPATIBLE="+id
			}
			launchable = launchable || ready[id]
		}
		if !launchable {
			unavailable = append(unavailable, chain...)
		}
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if len(unavailable) > 0 {
		return nil, errors.New(preflightFailureDetails(unavailable, incompatible, failures))
	}
	return ready, nil
}

// providerHelper ищет фиксированное имя только в физическом runtime движка.
// Комплект использует собранный helper. Checkout содержит исходный вход.
func providerHelper(home, id, source string) string {
	base := filepath.Join(filepath.Dir(home), "server")
	for _, path := range []string{
		filepath.Join(base, "runtime", "helpers", id+".mjs"),
		filepath.Join(base, "scripts", source),
	} {
		real, err := filepath.EvalSymlinks(path)
		if err != nil || real != path || !filepath.IsAbs(path) {
			continue
		}
		info, err := os.Lstat(path)
		if err == nil && info.Mode().IsRegular() {
			return path
		}
	}
	return ""
}

// probeProvider передаёт только metadata argv и безопасное окружение.
// Обычный вывод --version не может установить признак несовместимости GLM.
func probeProvider(ctx context.Context, candidate Candidate) error {
	path := candidate.Binary
	args := []string{"--version"}
	switch candidate.Provider {
	case "glm":
		helper := providerHelper(candidate.Run.FactoryHome, "glm-runtime-info", "glmRuntimeInfo.mts")
		if helper == "" {
			return adapterError(4, "отсутствует metadata helper GLM")
		}
		path, args = candidate.Node, []string{helper, "--probe", "--binary", candidate.Binary}
		if candidate.Run.CacheDirectory != "" {
			args = append(args, "--cache-dir", candidate.Run.CacheDirectory)
		}
	case "minimax":
		path, args = candidate.Node, []string{candidate.Wrapper, "--probe", "--bin", candidate.Binary}
		if candidate.Run.External != nil {
			args = append(args, "--cli-descriptor", candidate.Run.External.helperDescriptor())
		}
	case "qwen":
		path, args = candidate.Node, []string{candidate.Wrapper, "--metadata", "options", "--bin", candidate.Binary}
	}
	path, args = candidate.Run.External.command(path, args)
	env := metadataEnvironment(candidate.Provider, candidate.Run.Environment)
	timeout := 8 * time.Second
	if candidate.Provider == "minimax" && (runtime.GOOS != "linux" ||
		slices.Contains(env, "GRIGDESK_MINIMAX_SANDBOX=docker")) {
		// Локальному движку контейнеров нужно время на создание первой песочницы.
		timeout = 30 * time.Second
	}
	result := host.RunProcess(ctx, host.Process{Path: path, Args: args,
		Env:     candidate.Run.External.withEnvironment(env),
		Timeout: timeout, Limit: 64 * 1024, Owned: candidate.Provider == "minimax"})
	if candidate.Provider == "glm" && result.RC == 1 && !result.OutputOverflow {
		if incompatibleGLM(result.Stderr) {
			return &AdapterError{Code: 4, Marker: "RUNNER_SUPPLY_INCOMPATIBLE=glm"}
		}
		if glmProbeCode(result.Stderr) == "glm_factory_mode_unsupported" {
			return errProbeAccessMode
		}
	}
	if result.RC == 124 {
		return context.DeadlineExceeded
	}
	if candidate.Provider == "minimax" && (!result.OwnedTreeClosed ||
		strings.TrimSpace(string(result.Stdout)) != "minimax-acp-ready") {
		if result.OwnedTreeClosed && !result.OutputOverflow {
			if reason := minimaxFailureCode(result.RC, result.Stdout); reason != "" {
				return probeFailure(reason)
			}
		}
		return adapterError(4, "MiniMax Code не прошёл проверку запуска")
	}
	if result.RC != 0 || result.OutputOverflow || strings.TrimSpace(string(result.Stdout)) == "" {
		return adapterError(4, "metadata preflight недоступен")
	}
	return nil
}

func incompatibleGLM(raw []byte) bool {
	return slices.Contains([]string{
		"deepseek_binary_incompatible", "glm_runtime_incompatible", "glm_plugin_missing",
	}, glmProbeCode(raw))
}

// glmProbeCode извлекает только машинный код. Сообщение поставщика может содержать
// закрытые данные и не копируется в карточку или журнал этапа.
func glmProbeCode(raw []byte) string {
	var failure struct {
		Code string `json:"code"`
	}
	if !jsontext.Value(raw).IsValid() || json.Unmarshal(raw, &failure) != nil {
		return ""
	}
	return failure.Code
}

// metadataEnvironment передаёт параметры выбранного CLI. Helper GLM получает
// свой корень из поставки и оставляет stderr для машинного JSON. Qwen использует
// объявленные ключи только для metadata API выбранного сервиса.
func metadataEnvironment(provider string, environment []string) []string {
	if provider == "qwen" {
		return providerEnvironment(provider, environment)
	}
	var result []string
	for _, entry := range environment {
		key, _, _ := strings.Cut(entry, "=")
		if provider == "glm" && key == "FACTORY_HOME" {
			continue
		}
		nativeHome := (provider == "codex" && key == "CODEX_HOME") ||
			(provider == "claude" && key == "CLAUDE_CONFIG_DIR") ||
			(provider == "minimax" && (key == "GRIGDESK_MINIMAX_HOME" || key == "MINIMAX_DATA_DIR" ||
				key == "GRIGDESK_MINIMAX_SANDBOX"))
		if systemRunnerEnv(key) || nativeHome || slices.Contains([]string{
			"GRIGDESK_HOME", "GRIGDESK_GLM_API_MODE", "GRIGDESK_DEEPSEEK_RUNTIME_MODE",
			"GRIGDESK_QWEN_HOME", "GRIGDESK_QWEN_CONFIG_ROOT", "PYTHONDONTWRITEBYTECODE",
		}, key) {
			result = append(result, entry)
		}
	}
	return result
}
