package route

import (
	"errors"
	"fmt"
	"os"
	"strings"
)

// ValidatePlanChecks проверяет только явные пометки в документе своего этапа.
// CLI и хост выбирают его по ключу запуска, без пути из аргументов исполнителя.
func ValidatePlanChecks(stateDir, task, stage, allowed string) error {
	artifact, label := "plan", "план"
	switch stage {
	case "PLAN", "SKEPTIC":
	case "DIAGNOSE":
		artifact, label = "diagnosis", "диагноз"
	default:
		return nil
	}
	if !contextTaskID.MatchString(task) || stateDir == "" {
		return fmt.Errorf("%s: не задана задача или папка состояния", label)
	}
	root, err := os.OpenRoot(stateDir)
	if err != nil {
		return err
	}
	defer root.Close()
	name := textValue(contextArtifacts("", task)[artifact])
	raw, err := readRegularLimit(root, name, 2<<20)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}

	available := make(map[string]bool)
	for _, entry := range strings.Fields(allowed) {
		available[entry] = true
	}

	number := 0
	for line := range strings.SplitSeq(string(raw), "\n") {
		number++
		line = strings.TrimSpace(line)
		if !strings.HasPrefix(line, "<!-- grigdesk-check:") {
			continue
		}
		value, closed := strings.CutSuffix(strings.TrimPrefix(line, "<!-- grigdesk-check:"), "-->")
		fields := strings.Fields(value)
		if !closed || len(fields) != 2 || !runKeyPattern.MatchString(fields[0]) ||
			!entityPattern.MatchString(fields[1]) {
			return fmt.Errorf("%s, строка %d: формат <!-- grigdesk-check: ЭТАП возможность -->", label, number)
		}
		if !available[fields[0]+"/"+fields[1]] {
			return fmt.Errorf("%s, строка %d: %s не может выполнить %s. Выберите доступный этап проверки",
				label, number, fields[0], fields[1])
		}
	}
	return nil
}
