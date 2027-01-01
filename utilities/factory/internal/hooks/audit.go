package hooks

import (
	"context"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"
)

type TestSuite struct {
	ID          string
	Description string
}

// DescribeAuditTests запрашивает у профиля только описание набора для конкретного маршрута.
// Отсутствие хука не разрешает повтор какой-либо команды маршрута по умолчанию.
func DescribeAuditTests(ctx context.Context, inv Invocation, task, routeID string) (TestSuite, error) {
	if !commandTask.MatchString(task) || !commandEntity.MatchString(routeID) {
		return TestSuite{}, fmt.Errorf("audit-tests: недопустимый идентификатор вызова")
	}
	return describeTests(ctx, inv, "audit-describe", task, routeID)
}

// DescribeStageTests сверяет выбор опубликованного узла со списком доверенного профиля.
// Пробный вызов не получает контекст запуска, путь к файлу или произвольную команду.
func DescribeStageTests(ctx context.Context, inv Invocation, input CommandInput) (TestSuite, error) {
	if !commandTask.MatchString(input.Task) || !commandEntity.MatchString(input.Route) ||
		!commandEntity.MatchString(input.Node) || !commandRunKey.MatchString(input.RunKey) ||
		input.Node != strings.ToLower(input.RunKey) || !commandEntity.MatchString(input.CommandID) {
		return TestSuite{}, fmt.Errorf("profile-tests: недопустимый идентификатор вызова")
	}

	suite, err := describeTests(ctx, inv, "stage-tests-describe", input.Task, input.Route,
		input.Node, input.RunKey, input.CommandID)
	if err != nil {
		return TestSuite{}, err
	}
	if suite.ID != input.CommandID {
		return TestSuite{}, fmt.Errorf("профиль не подтвердил набор %s", input.CommandID)
	}
	return suite, nil
}

// describeTests допускает ровно одну строку с именем и описанием.
// Пустой ответ разрешён только вызывающему коду необязательного аудита.
func describeTests(ctx context.Context, inv Invocation, operation string, args ...string) (TestSuite, error) {
	if inv.Timeout <= 0 || inv.Timeout > 15*time.Second {
		inv.Timeout = 15 * time.Second
	}
	result := runBridge(ctx, inv, operation, args...)
	if ctx.Err() != nil {
		return TestSuite{}, ctx.Err()
	}
	if err := hookFailure(operation, result); err != nil {
		return TestSuite{}, err
	}
	if result.OutputOverflow || !utf8.Valid(result.Stdout) {
		return TestSuite{}, fmt.Errorf("%s: некорректный ответ профиля", operation)
	}
	line := strings.TrimSuffix(string(result.Stdout), "\n")
	if line == "" {
		return TestSuite{}, nil
	}
	id, description, ok := strings.Cut(line, "\t")
	if !ok || !commandEntity.MatchString(id) || !commandText(description, 300) ||
		strings.TrimSpace(description) == "" || strings.ContainsAny(description, "\u2028\u2029") {
		return TestSuite{}, fmt.Errorf("%s: ожидались имя набора и описание через табуляцию", operation)
	}
	return TestSuite{ID: id, Description: description}, nil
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

// RunStageTests запускает только выделенный хук проекта с подтверждённым именем.
// Маршрут не может подставить вместо него обычную команду доставки или проверки.
func RunStageTests(
	ctx context.Context, inv Invocation, input CommandInput,
) (CommandVerdict, int, error) {
	if input.Node != strings.ToLower(input.RunKey) {
		return CommandVerdict{}, 78, fmt.Errorf("profile-tests: ключ не соответствует узлу")
	}
	return runVerdict(ctx, inv, "stage-tests-run", input)
}
