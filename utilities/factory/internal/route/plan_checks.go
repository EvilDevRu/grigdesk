package route

import (
	"errors"
	"fmt"
	"os"
	"strings"
)

// ValidatePlanChecks читает только явные пометки в документе задачи.
// Одинаковая проверка до stage-result и на хосте позволяет исправить план в текущем запуске.
func ValidatePlanChecks(stateDir, task, allowed string) error {
	if !contextTaskID.MatchString(task) || stateDir == "" {
		return fmt.Errorf("проверка плана: не задана задача или папка состояния")
	}
	root, err := os.OpenRoot(stateDir)
	if err != nil {
		return err
	}
	defer root.Close()
	name := textValue(contextArtifacts("", task)["plan"])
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
			return fmt.Errorf("план, строка %d: формат <!-- grigdesk-check: ЭТАП возможность -->", number)
		}
		if !available[fields[0]+"/"+fields[1]] {
			return fmt.Errorf("план, строка %d: %s не может выполнить %s. Выберите доступный этап проверки",
				number, fields[0], fields[1])
		}
	}
	return nil
}
