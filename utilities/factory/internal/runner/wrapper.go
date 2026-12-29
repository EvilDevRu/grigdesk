package runner

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"

	"grigdesk.local/tools/utilities/factory/internal/host"
)

func checkWrapperPolicy(policy routePolicy, effort string) *AdapterError {
	if policy.filesystem != "state-only" && policy.filesystem != "workspace-write" {
		return adapterError(4, "filesystem policy не поддерживается")
	}
	if !slices.Contains([]string{"", "off", "low", "high", "max"}, effort) {
		return adapterError(4, "effort не поддерживается")
	}
	return nil
}

// runACPWrapper готовит private prompt под run и передаёт только filename.
// Wrapper получает точные пути binary/cwd и проверенный набор опций.
func runACPWrapper(
	run Run, node, provider, mode, prompt string, environment []string,
) (host.ProcessResult, *AdapterError) {
	call, err := prepareACPWrapper(run, node, provider, mode, prompt, environment)
	if err != nil {
		return host.ProcessResult{}, err
	}
	return run.invoke(provider, call)
}

// prepareACPWrapper отделяет подготовку от старта. Адаптер может подписаться
// на удержанный журнал, не переоткрывая его по имени после выхода runner.
func prepareACPWrapper(
	run Run, node, provider, mode, prompt string, environment []string,
) (invocation, *AdapterError) {
	if !filepath.IsAbs(run.Binary) || filepath.Clean(run.Binary) != run.Binary {
		return invocation{}, adapterError(4, "нет физического бинарника из descriptor")
	}
	physical, pathErr := providerExecutable(provider, run.Binary)
	if pathErr != nil || physical != run.Binary {
		return invocation{}, adapterError(4, "бинарник descriptor недоступен")
	}
	if run.Wrapper != "" {
		actual, err := filepath.EvalSymlinks(run.Wrapper)
		if err != nil || actual != run.Wrapper || !filepath.IsAbs(run.Wrapper) {
			return invocation{}, adapterError(4, "wrapper не прошёл проверку path")
		}
	}
	root := filepath.Join(run.Dir, provider)
	if err := os.Mkdir(root, 0700); err != nil {
		return invocation{}, adapterError(78, err.Error())
	}
	file := filepath.Join(root, "prompt.md")
	// На Windows Unix mode не ограничивает наследование. Создаём prompt с
	// тем же приватным DACL, которым защищены потоки и метаданные запуска.
	output, err := host.OpenPath(file, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600, 0)
	if err != nil {
		return invocation{}, adapterError(78, err.Error())
	}
	_, writeErr := output.WriteString(prompt)
	if err := errors.Join(writeErr, output.Close()); err != nil {
		return invocation{}, adapterError(78, err.Error())
	}
	cwd := run.Worktree
	if mode == "state-only" || mode == "read-only" {
		cwd = run.Store.StateDir
	}
	args := make([]string, 0, 24)
	if run.Wrapper != "" {
		args = append(args, run.Wrapper)
	}
	args = append(args, "--bin", run.Binary, "--cwd", cwd, "--run-dir", run.Dir,
		"--runtime-home", filepath.Join(root, "runtime"), "--prompt-file", file,
		"--model", run.Model, "--mode", mode)
	if run.Effort != "" {
		args = append(args, "--effort", run.Effort)
	}
	if run.RuntimeHome != "" && provider == "deepseek" {
		args = append(args, "--artifact-dir", run.RuntimeHome)
	}
	if provider == "minimax" && run.External != nil {
		args = append(args, "--cli-descriptor", run.External.helperDescriptor())
	}
	dsh := provider == "deepseek" || provider == "glm"
	if run.RuntimeIdentity != "" && dsh {
		args = append(args, "--runtime-identity", run.RuntimeIdentity, "--runtime-version", run.Version)
	}
	if run.CacheDirectory != "" && dsh {
		args = append(args, "--cache-dir", run.CacheDirectory)
	}
	return invocation{path: node, cwd: cwd, args: args, env: environment, deferred: true}, nil
}

func noACPActivity(raw []byte) bool {
	if raw == nil {
		return false
	}
	for _, line := range bytes.Split(raw, []byte{'\n'}) {
		if len(bytes.TrimSpace(line)) == 0 {
			continue
		}
		var row struct {
			Event string `json:"event"`
		}
		if json.Unmarshal(line, &row) != nil || row.Event == "" ||
			row.Event == "agent_message_chunk" || row.Event == "tool_call" {
			return false
		}
	}
	return true
}

func processClass(rc int) string {
	switch rc {
	case 0:
		return "ok"
	case 124:
		return "timeout"
	default:
		return "unknown"
	}
}
