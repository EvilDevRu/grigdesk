package hooks

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"grigdesk.local/tools/utilities/factory/internal/host"
	"grigdesk.local/tools/utilities/factory/internal/route"
)

type NodeEvidenceInput struct {
	Task, Route, Node, RunKey, Outcome, RunID, ContextFile string
}

var evidenceRunID = regexp.MustCompile(`^[A-Za-z0-9._-]{1,160}$`)

// RunNodeEvidence проверяет сдачу с точной identity и возвращает последнюю строку хука.
// Код 78 с пустой причиной означает, что необязательный хук не объявлен.
func RunNodeEvidence(ctx context.Context, invocation Invocation, input NodeEvidenceInput) (int, string) {
	if !commandTask.MatchString(input.Task) || !commandEntity.MatchString(input.Route) ||
		!commandEntity.MatchString(input.Node) || !commandRunKey.MatchString(input.RunKey) ||
		!evidenceRunID.MatchString(input.RunID) || input.RunID == "." || input.RunID == ".." ||
		(input.Outcome != "done" && input.Outcome != "skipped") {
		return 78, "node-evidence: недопустимые аргументы вызова"
	}
	if err := CheckFile(input.ContextFile, "context"); err != nil {
		return 78, err.Error()
	}
	result := runBridge(ctx, invocation, "node-evidence",
		input.Task, input.Route, input.Node, input.RunKey, input.Outcome, input.RunID, input.ContextFile)
	if (result.RC == 130 || result.OwnedTreeClosed) && errors.Is(ctx.Err(), context.Canceled) {
		return 130, ctx.Err().Error()
	}
	if result.RC == 78 && len(result.Stdout) == 0 &&
		lastHookLine(result.Stderr) == "нет хука profile_route_node_evidence_check" {
		return 78, ""
	}
	reason := lastHookLine(result.Stdout)
	if result.RC != 0 && (reason == "" || result.OutputOverflow) {
		reason = fmt.Sprintf("проверка доказательств профиля завершилась с кодом %d", result.RC)
	}
	return result.RC, reason
}

// lastHookLine пропускает пустые строки в конце вывода.
// Текст причины сохраняется дословно, без перевода строки.
func lastHookLine(output []byte) string {
	lines := strings.Split(string(output), "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		line := strings.TrimSuffix(lines[i], "\r")
		if strings.TrimSpace(line) != "" {
			return line
		}
	}
	return ""
}

// StageOutputKey допускает один логический ключ артефакта для изолированного этапа.
// Пустой ответ сохраняет прежний протокол, ошибка профиля запрещает запуск.
func StageOutputKey(
	ctx context.Context, invocation Invocation, task, routeID, node, stage string,
) (string, error) {
	if !commandTask.MatchString(task) || !commandEntity.MatchString(routeID) ||
		!commandEntity.MatchString(node) || !commandRunKey.MatchString(stage) {
		return "", fmt.Errorf("stage-output: недопустимые аргументы вызова")
	}
	result := runBridge(ctx, invocation, "stage-output", task, routeID, node, stage)
	if result.RC == 78 && lastHookLine(result.Stderr) == "нет хука profile_route_node_evidence_check" {
		return "", fmt.Errorf("stage-output: профиль должен проверять сдачу через profile_route_node_evidence_check")
	}
	key := strings.TrimSuffix(string(result.Stdout), "\n")
	if result.RC != 0 || result.OutputOverflow ||
		key != "" && route.StageOutputName(task, key) == "" {
		return "", fmt.Errorf("stage-output: профиль не подтвердил выходной документ этапа %s", stage)
	}
	return key, nil
}

// StageResultCheck читает необязательный путь предпроверки для запуска агента.
// Отсутствующий или неприменимый файл оставляет сдачу доверенному evidence-хуку.
func StageResultCheck(ctx context.Context, invocation Invocation, task, runKey string) string {
	if !commandTask.MatchString(task) || !commandRunKey.MatchString(runKey) {
		return ""
	}
	result := runBridge(ctx, invocation, "stage-result-check", task, runKey)
	if result.RC != 0 || result.OutputOverflow {
		return ""
	}
	path := strings.TrimRight(string(result.Stdout), "\r\n")
	if !filepath.IsAbs(path) || strings.ContainsAny(path, "\r\n\x00") {
		return ""
	}
	info, err := os.Stat(path)
	if err != nil || !host.Executable(path, info) {
		return ""
	}
	return path
}
