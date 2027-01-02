package cleanup

import (
	"errors"
	"maps"
	"path"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

const interruptedMinMS int64 = 3_600_000

type options struct {
	json        bool
	inventory   bool
	interrupted bool
	topic       string
	scope       string
	action      string
	project     string
	unassigned  bool
	names       map[string]bool
	age         int64
	keep        int64
	apply       string
}

var duration = regexp.MustCompile(`^([1-9][0-9]*)([mhd])$`)
var projectID = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,40}$`)
var runName = regexp.MustCompile(`^(run-[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}|cache-[a-f0-9]{64})$`)
var confirmation = regexp.MustCompile(`^[a-f0-9]{64}$`)
var invalidOptions = errors.New("storage.invalid")

// parse проверяет сочетания до входа на сервер. Удаление недоступно без кода
// предыдущего расчёта, а два фильтра одного вида составляют явный список.
func parse(argv []string) (options, error) {
	result := options{scope: "topics", action: "remove", names: make(map[string]bool)}
	seen := make(map[string]bool)
	for len(argv) > 0 {
		flag := argv[0]
		argv = argv[1:]
		if seen[flag] && flag != "--run" && flag != "--artifact" {
			return result, invalidOptions
		}
		seen[flag] = true
		switch flag {
		case "--json":
			result.json = true
		case "--dry-run":
		case "--inventory":
			result.inventory = true
		case "--chat-runs":
			result.scope = "runs"
		case "--interrupted":
			result.interrupted = true
		case "--no-project":
			result.unassigned = true
		case "--temporary", "--cache", "--pin", "--unpin":
			if result.action != "remove" {
				return result, invalidOptions
			}
			result.action = flag[2:]
		default:
			if len(argv) == 0 || argv[0] == "" || strings.HasPrefix(argv[0], "--") {
				return result, invalidOptions
			}
			if err := result.value(flag, argv[0]); err != nil {
				return result, err
			}
			argv = argv[1:]
		}
	}
	if result.inventory {
		for flag := range seen {
			if flag != "--inventory" && flag != "--topic" && flag != "--json" {
				return result, errInventoryFilters
			}
		}
	} else if seen["--topic"] {
		return result, errInventoryTopic
	}
	if seen["--apply"] && seen["--dry-run"] || seen["--project"] && result.unassigned ||
		result.scope == "runs" && (seen["--artifact"] || result.keep != 0) ||
		result.scope == "topics" && (seen["--run"] || result.action != "remove" ||
			seen["--project"] || result.unassigned) {
		return result, invalidOptions
	}
	if result.interrupted {
		if result.scope != "runs" || result.action != "remove" || result.age > 0 && result.age < interruptedMinMS {
			return result, invalidOptions
		}
		for name := range result.names {
			if !strings.HasPrefix(name, "run-") {
				return result, invalidOptions
			}
		}
	}
	return result, nil
}

// value допускает только точные имена из отчёта. Относительные пути тем
// сравниваются как строки и никогда не используются для доступа к файлам.
func (rules *options) value(flag, value string) error {
	switch flag {
	case "--topic":
		if !validInventoryTopic(value) {
			return errInventoryTopic
		}
		rules.topic = value
	case "--project":
		if !projectID.MatchString(value) {
			return invalidOptions
		}
		rules.project = value
	case "--run", "--artifact":
		first, _, _ := strings.Cut(value, "/")
		if strings.ContainsRune(value, 0) || path.Clean(value) != value || first == "" ||
			first == "." || first == ".." || first == "chat-runs" || rules.names[value] ||
			len(rules.names) >= maxSelection || flag == "--run" && !runName.MatchString(value) {
			return invalidOptions
		}
		rules.names[value] = true
	case "--apply":
		if !confirmation.MatchString(value) {
			return invalidOptions
		}
		rules.apply = value
	case "--older-than":
		parsed := duration.FindStringSubmatch(value)
		if len(parsed) == 0 {
			return errors.New("cleanup.invalidDuration")
		}
		unit := map[string]int64{"m": 60_000, "h": 3_600_000, "d": 86_400_000}[parsed[2]]
		number, err := strconv.ParseInt(parsed[1], 10, 64)
		if err != nil || number > (1<<53-1)/unit {
			return errors.New("cleanup.invalidDuration")
		}
		rules.age = number * unit
	case "--keep-generations":
		number, err := strconv.ParseUint(value, 10, 53)
		if err != nil || number == 0 {
			return errors.New("cleanup.invalidKeep")
		}
		rules.keep = int64(number)
	default:
		return invalidOptions
	}
	return nil
}

// Для пакетной уборки действие известно до обхода. Меню даёт выбрать
// его позже, а для работы с меткой нужен полный снимок запуска.
func (rules options) previewAction() string {
	if rules.scope == "runs" && (rules.action == "temporary" || rules.action == "cache" ||
		rules.action == "remove") {
		return rules.action
	}
	return ""
}

// request оставляет серверу значения по умолчанию. Отсутствие фильтра
// включает все проекты, явный null ограничивает выбор отдельными чатами.
func (rules options) request() map[string]any {
	body := map[string]any{"scope": rules.scope}
	if action := rules.previewAction(); action != "" {
		body["action"] = action
	}
	if rules.interrupted {
		body["interrupted"] = true
	}
	if rules.scope == "runs" && len(rules.names) > 0 {
		body["runNames"] = slices.Sorted(maps.Keys(rules.names))
	}
	if rules.project != "" {
		body["projectId"] = rules.project
	} else if rules.unassigned {
		body["projectId"] = nil
	}
	if rules.age > 0 {
		body["olderThanMs"] = rules.age
	}
	if rules.keep > 0 {
		body["keepGenerations"] = rules.keep
	}
	return body
}
