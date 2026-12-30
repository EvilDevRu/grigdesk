package hooks

import (
	"context"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"
)

type AuditSuite struct {
	ID          string
	Description string
}

// DescribeAuditTests запрашивает у профиля только описание набора для конкретного маршрута.
// Отсутствие хука не разрешает повтор какой-либо команды маршрута по умолчанию.
func DescribeAuditTests(ctx context.Context, inv Invocation, task, routeID string) (AuditSuite, error) {
	if !commandTask.MatchString(task) || !commandEntity.MatchString(routeID) {
		return AuditSuite{}, fmt.Errorf("audit-tests: недопустимый идентификатор вызова")
	}
	if inv.Timeout <= 0 || inv.Timeout > 15*time.Second {
		inv.Timeout = 15 * time.Second
	}
	result := runBridge(ctx, inv, "audit-describe", task, routeID)
	if ctx.Err() != nil {
		return AuditSuite{}, ctx.Err()
	}
	if err := hookFailure("audit-describe", result); err != nil {
		return AuditSuite{}, err
	}
	if result.OutputOverflow || !utf8.Valid(result.Stdout) {
		return AuditSuite{}, fmt.Errorf("audit-tests: некорректный ответ профиля")
	}
	line := strings.TrimSuffix(string(result.Stdout), "\n")
	if line == "" {
		return AuditSuite{}, nil
	}
	id, description, ok := strings.Cut(line, "\t")
	if !ok || !commandEntity.MatchString(id) || !commandText(description, 300) ||
		strings.TrimSpace(description) == "" || strings.ContainsAny(description, "\u2028\u2029") {
		return AuditSuite{}, fmt.Errorf("audit-tests: ожидались имя набора и описание через табуляцию")
	}
	return AuditSuite{ID: id, Description: description}, nil
}

// RunAuditTests вызывает отдельный вход только для AUDIT с именем набора от профиля.
// Валидатор обычных команд контролирует размер, тип исхода и владельца ошибки.
func RunAuditTests(
	ctx context.Context, inv Invocation, input CommandInput,
) (CommandVerdict, int, error) {
	if input.Node != "audit" || input.RunKey != "AUDIT" {
		return CommandVerdict{}, 78, fmt.Errorf("audit-tests: нужен узел AUDIT")
	}
	return runVerdict(ctx, inv, "audit-run", input)
}
