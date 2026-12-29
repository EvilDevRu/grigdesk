package cleanup

import (
	"context"
	"errors"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"

	"grigdesk.local/tools/shared/i18n"
	"grigdesk.local/tools/utilities/ctl/internal/service"
	ctlterm "grigdesk.local/tools/utilities/ctl/internal/terminal"
)

// artifactRoot задаёт путь автономного учёта. Эту папку нельзя передать
// серверу вместо корня хранилища выбранной машины.
func artifactRoot(env map[string]string) (string, error) {
	name := env["GRIGDESK_ARTIFACTS_DIR"]
	if name == "" {
		data, err := service.DataDirectory(env)
		if err != nil {
			return "", err
		}
		name = filepath.Join(data, "artifacts")
	}
	if !filepath.IsAbs(name) || filepath.Clean(name) == "/" {
		return "", errors.New("Уборка требует абсолютный корень артефактов.")
	}
	physical, err := filepath.EvalSymlinks(name)
	if errors.Is(err, os.ErrNotExist) {
		return filepath.Clean(name), nil
	}
	if err != nil {
		return "", err
	}
	if physical == "/" {
		return "", errors.New("Корень файловой системы нельзя убирать.")
	}
	return physical, nil
}

const maxSelection = 5000

// Run оставляет на машине только автономную инвентаризацию. Даже без --dry-run
// команда показывает расчёт и ждёт отдельного вызова с кодом --apply.
func Run(ctx context.Context, settings service.Settings, argv []string, terminal service.Terminal) int {
	lang := i18n.CLIForEnvironment(settings.Env)
	rules, err := parse(argv)
	if err != nil {
		return terminal.Fail(lang.Text(err.Error()), 2)
	}
	if rules.inventory {
		root, err := artifactRoot(settings.Env)
		if err != nil {
			return terminal.Fail(err.Error(), 1)
		}
		return runInventory(ctx, root, rules, settings.Env, lang, terminal)
	}
	client, err := connect(ctx, settings, terminal)
	if err == nil {
		err = client.review(ctx, rules, nil)
	}
	return outcome(ctx, err, lang, terminal)
}

// outcome отличает отказ сервера от неполного отчёта, уже напечатанного командой.
// После отправки подтверждения предупреждение о неизвестном результате выдаётся отдельно.
func outcome(ctx context.Context, err error, lang i18n.CLI, term service.Terminal) int {
	if err == nil {
		return 0
	}
	code := 1
	if ctx.Err() != nil {
		code = 130
	}
	if !errors.Is(err, incomplete) {
		key := err.Error()
		if ctx.Err() != nil && key != "storage.uncertain" {
			key = "storage.interrupted"
		}
		term.Fail(lang.Text(key), code)
	}
	return code
}

var incomplete = errors.New("storage.incomplete")

// review удерживает одну сессию от запроса до отчёта. Выход из мастера
// и завершение пакетного просмотра освобождают один и тот же серверный снимок.
func (client *folderClient) review(ctx context.Context, rules options, choose ctlterm.ChooseFunc) error {
	id, err := client.start(ctx, "/previews", rules.request())
	if err != nil {
		return err
	}
	defer client.release(id)
	view, err := client.read(ctx, id, "preview", rules)
	if err != nil {
		return err
	}
	if view.Operation.Status != "done" && (view.Operation.Status != "partial" ||
		choose == nil && len(rules.names) == 0) {
		return client.print(view, rules, nil, estimate{})
	}
	if !validPreview(view.Rows, rules) {
		return invalidReply
	}
	if choose != nil {
		return client.pick(ctx, view, rules, choose)
	}
	entries, selected, err := filter(view.Rows, rules)
	if err != nil {
		return err
	}
	view.Rows = entries
	if len(rules.names) > 0 {
		// В явный отчёт вошли только запрошенные и проверенные строки.
		// Ошибки соседних папок не запрещают работу с этим выбором.
		view.Operation.Errors = 0
		view.Operation.Status = "done"
	}
	if len(selected) == 0 || len(selected) > maxSelection {
		if rules.apply != "" {
			return errors.New("storage.changed")
		}
		if err := client.print(view, rules, selected, estimate{}); err != nil {
			return err
		}
		if len(selected) > maxSelection {
			return errors.New("storage.limit")
		}
		return nil
	}
	return client.reviewSelection(ctx, view, rules, selected, nil)
}

// validPreview проверяет соответствие ответа запрошенной области. При неполной
// странице или повторе номера нельзя соотнести отметку человека с папкой.
func validPreview(rows []row, rules options) bool {
	seen := make(map[int]bool)
	for _, item := range rows {
		if item.Status == "skipped" || item.Status == "error" {
			continue
		}
		if item.Status != "candidate" || item.Reason != nil || item.Path == "" {
			return false
		}
		id := item.TopicID
		if rules.scope == "runs" {
			if item.Run == nil || id != 0 || item.Run.Chat < 1 || item.Run.Actions == nil ||
				rules.project != "" && item.Run.ProjectID != rules.project ||
				rules.unassigned && item.Run.ProjectID != "" {
				return false
			}
			if rules.interrupted {
				if item.Run.OutcomeAt <= 0 || item.Run.FinishedAt != nil || item.Run.SharedCache ||
					item.Run.Pinned || !slices.Equal(item.Run.Actions, []string{"remove"}) {
					return false
				}
			} else if item.Run.OutcomeAt != 0 {
				return false
			}
			id = item.Run.ID
		} else if item.Run != nil {
			return false
		}
		if id <= 0 || seen[id] {
			return false
		}
		seen[id] = true
	}
	return true
}

// filter сопоставляет точные имена с доступными номерами. Пропущенная папка,
// два совпадения или неподходящее действие останавливают весь явный выбор.
func filter(rows []row, rules options) ([]row, []row, error) {
	entries := make([]row, 0)
	selected := make([]row, 0)
	seen := make(map[string]bool)
	for _, item := range rows {
		name := item.Path
		if rules.scope == "runs" {
			name = path.Base(name)
		}
		if len(rules.names) > 0 && !rules.names[name] {
			continue
		}
		entries = append(entries, item)
		available := item.available(rules.action)
		if len(rules.names) > 0 && (seen[name] || !available) {
			return nil, nil, errors.New("storage.notEligible")
		}
		seen[name] = true
		if available {
			selected = append(selected, item)
		}
	}
	if len(rules.names) > 0 && len(seen) != len(rules.names) {
		return nil, nil, errors.New("storage.notEligible")
	}
	return entries, selected, nil
}

// available использует только список действий, разрешённых сервером.
// Наличие папки на диске само по себе не даёт разрешения на выбор.
func (item row) available(action string) bool {
	if item.Status != "candidate" {
		return false
	}
	if item.Run != nil {
		return slices.Contains(item.Run.Actions, action)
	}
	return item.TopicID > 0 && action == "remove"
}

// reviewSelection запрашивает точный итог только для отмеченных строк.
// Ни одна ветка интерфейса не отправляет на сервер путь или произвольную команду.
func (client *folderClient) reviewSelection(ctx context.Context, view page, rules options,
	selected []row, choose ctlterm.ChooseFunc) error {
	choice := plan{PreviewID: view.Operation.ID, Action: rules.action}
	for _, item := range selected {
		if rules.scope == "runs" && item.Run != nil {
			choice.IDs = append(choice.IDs, item.Run.ID)
		} else if rules.scope == "topics" && item.Run == nil {
			choice.IDs = append(choice.IDs, item.TopicID)
		} else {
			return invalidReply
		}
	}
	total, err := client.estimate(ctx, choice)
	if err != nil {
		return err
	}
	if choose != nil {
		if err := client.confirm(view.Operation, rules, selected, total, choose); err != nil {
			return err
		}
	} else if rules.apply == "" {
		return client.print(view, rules, selected, total)
	} else if rules.apply != total.Confirmation {
		return errors.New("storage.changed")
	}
	choice.Confirmation = total.Confirmation
	choice.AcceptLoss = rules.action != "pin"
	id, err := client.start(ctx, "/cleanups", choice)
	if err != nil {
		if err == invalidReply {
			return errors.New("storage.uncertain")
		}
		return err
	}
	client.accepted = choice.PreviewID
	result, err := client.read(ctx, id, "cleanup", rules)
	if err != nil || result.Operation.Status == "done" && len(result.Rows) != len(selected) {
		client.term.Fail(strings.ReplaceAll(client.lang.Text("storage.operation"), "{id}", id), 1)
		return errors.New("storage.uncertain")
	}
	return client.print(result, rules, selected, total)
}
