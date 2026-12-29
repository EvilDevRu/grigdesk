package cleanup

import (
	"context"
	"path"
	"strconv"
	"strings"

	"grigdesk.local/tools/shared/i18n"
	"grigdesk.local/tools/utilities/ctl/internal/service"
	ctlterm "grigdesk.local/tools/utilities/ctl/internal/terminal"
)

const back = ctlterm.Exit(2)

// Wizard использует экран родительского меню. Вход в раздел и запрос
// локального отчёта о размерах работают даже при выключенной службе.
func Wizard(ctx context.Context, settings service.Settings, term service.Terminal,
	choose ctlterm.ChooseFunc) (int, error) {
	lang := i18n.CLIForEnvironment(settings.Env)
	current := 0
	for {
		index, err := choose(ctlterm.Choice{
			Title: lang.Text("artifactsCleanup"), Current: current, Navigation: lang.Text("navigation"),
			Options: []string{lang.Text("storage.runs"), lang.Text("storage.topics"),
				lang.Text("storage.inventory"), lang.Text("storage.interruptedRuns"), lang.Text("storage.back")},
		})
		if err != nil {
			return 0, err
		}
		switch index {
		case 2:
			return Run(ctx, settings, []string{"--inventory"}, term), nil
		case 4:
			return 0, back
		}
		current = index
		client, err := connect(ctx, settings, term)
		if err == nil {
			if index == 0 || index == 3 {
				err = client.projects(ctx, choose, index == 3)
			} else {
				err = client.review(ctx, options{scope: "topics", action: "remove"}, choose)
			}
		}
		if err == back {
			continue
		}
		if _, ok := err.(ctlterm.Exit); ok {
			return 0, err
		}
		return outcome(ctx, err, lang, term), nil
	}
}

// projects предлагает паспорта машины до обхода диска. Пункт без проекта
// отправляет явный null, а общий обзор не передаёт поле projectId.
func (client *folderClient) projects(ctx context.Context, choose ctlterm.ChooseFunc, interrupted bool) error {
	lang := client.lang
	details := []string{client.rootLabel()}
	if interrupted {
		details = append(details, interruptedPolicy(lang, interruptedMinMS))
	}
	labels := []string{lang.Text("storage.allProjects"), lang.Text("storage.unassigned")}
	for _, project := range client.source.Projects {
		labels = append(labels, service.Printable(project.Title)+"  · "+project.ID)
	}
	labels = append(labels, lang.Text("storage.back"))
	current := 0
	for {
		index, err := choose(ctlterm.Choice{
			Title: lang.Text("storage.project"), Details: details,
			Options: labels, Current: current, Navigation: lang.Text("navigation"),
		})
		if err != nil {
			return err
		}
		if index == len(labels)-1 {
			return back
		}
		current = index
		rules := options{scope: "runs", unassigned: index == 1, interrupted: interrupted}
		if interrupted {
			rules.action = "remove"
		}
		if index >= 2 {
			rules.project = client.source.Projects[index-2].ID
		}
		if err := client.review(ctx, rules, choose); err != back {
			return err
		}
	}
}

// pick меняет действие внутри готового снимка. Первым идёт удаление
// временных файлов, удаление всего запуска требует отдельного выбора.
func (client *folderClient) pick(ctx context.Context, view page, rules options,
	choose ctlterm.ChooseFunc) error {
	if rules.scope == "topics" || rules.interrupted {
		return client.groups(ctx, view, rules, choose)
	}
	lang := client.lang
	actions := []string{"temporary", "cache", "remove", "pin", "unpin"}
	labels := make([]string, 0)
	for _, action := range actions {
		count := 0
		for _, item := range view.Rows {
			if item.available(action) {
				count++
			}
		}
		labels = append(labels, lang.Text("storage.actions."+action)+"  ("+strconv.Itoa(count)+")")
	}
	labels = append(labels, lang.Text("storage.back"))
	current := 0
	for {
		index, err := choose(ctlterm.Choice{
			Title: lang.Text("storage.action"), Options: labels, Navigation: lang.Text("navigation"),
			Details: []string{client.rootLabel(), lang.Text("storage.layout")}, Current: current,
		})
		if err != nil {
			return err
		}
		if index == len(actions) {
			return back
		}
		current = index
		rules.action = actions[index]
		if err := client.groups(ctx, view, rules, choose); err != back {
			return err
		}
	}
}

// groups собирает запуски по выданному сервером номеру чата. При совпадении
// заголовков группы остаются различимы по номеру и проекту.
func (client *folderClient) groups(ctx context.Context, view page, rules options,
	choose ctlterm.ChooseFunc) error {
	lang := client.lang
	groups := map[int][]row{}
	labels := []string{lang.Text("storage.allEligible")}
	ids := []int{0}
	var skipped []string
	for _, item := range view.Rows {
		if !item.available(rules.action) {
			skipped = append(skipped, item.label(lang, rules.action))
			continue
		}
		groups[0] = append(groups[0], item)
		if entry := item.Run; entry != nil {
			if len(groups[entry.Chat]) == 0 {
				labels = append(labels, entry.chatLabel(lang))
				ids = append(ids, entry.Chat)
			}
			groups[entry.Chat] = append(groups[entry.Chat], item)
		}
	}
	if len(groups[0]) == 0 {
		details := []string{client.rootLabel(), summary(lang, 0, 0)}
		if rules.scope == "topics" {
			details = append(details, topicPolicy(lang, view.Operation.Age, view.Operation.Keep))
		}
		if rules.interrupted {
			details = append(details, interruptedPolicy(lang, view.Operation.Age))
		}
		return client.inspect(lang.Text("storage.empty"), append(details, skipped...), choose)
	}
	if rules.scope == "topics" {
		return client.mark(ctx, view, rules, groups[0], skipped, choose)
	}
	labels = append(labels, lang.Text("storage.back"))
	details := []string{lang.Text("storage.chatSize")}
	if rules.interrupted {
		details = []string{interruptedPolicy(lang, view.Operation.Age)}
	}
	current := 0
	for {
		index, err := choose(ctlterm.Choice{
			Title: lang.Text("storage.chat"), Options: labels, Current: current,
			Details: details, Navigation: lang.Text("navigation"),
		})
		if err != nil {
			return err
		}
		if index == len(ids) {
			return back
		}
		current = index
		if err := client.mark(ctx, view, rules, groups[ids[index]], skipped, choose); err != back {
			return err
		}
	}
}

// chatLabel отделяет общий кэш от переписки и оставляет идентификатор проекта
// рядом с номером чата даже при отсутствии заголовка.
func (entry *run) chatLabel(lang i18n.CLI) string {
	project := entry.ProjectID
	if project == "" {
		project = lang.Text("storage.unassigned")
	}
	title := entry.Title
	if entry.SharedCache {
		title = lang.Text("storage.shared")
	}
	return service.Printable(formatInventorySize(entry.ChatBytes, lang) + "  #" +
		strconv.Itoa(entry.Chat) + "  " + project + "  " + title)
}

// inspect показывает причины пропуска даже при пустом выборе. Подробности
// прокручиваются отдельно от единственной доступной кнопки возврата.
func (client *folderClient) inspect(title string, details []string, choose ctlterm.ChooseFunc) error {
	_, err := choose(ctlterm.Choice{
		Title: title, Details: details, Options: []string{client.lang.Text("storage.back")},
		Navigation: client.lang.Text("navigation"), Paging: client.lang.Text("cleanup.navigation"),
	})
	if err != nil {
		return err
	}
	return back
}

// reviewKey позволяет проверить выбор из середины длинного списка.
// Горячая клавиша не применяется на экране окончательного подтверждения.
func reviewKey(key byte) (int, error) {
	switch key {
	case 'v', 'V':
		return 0, nil
	case 'q':
		return -1, back
	}
	return -1, nil
}

// mark начинает с пустого выбора. После отмены последнего вопроса отметки
// сохраняются, а повторный просмотр только запрашивает новую оценку на сервере.
func (client *folderClient) mark(ctx context.Context, view page, rules options, entries []row,
	skipped []string, choose ctlterm.ChooseFunc) error {
	lang := client.lang
	marked := make(map[int]bool)
	captions := make([]string, len(entries))
	for index, item := range entries {
		captions[index] = item.volume(rules.action, lang) + "  " + service.Printable(item.Path)
		if item.Run != nil {
			chat := "  #" + strconv.Itoa(item.Run.Chat)
			captions[index] = item.volume(rules.action, lang) + chat + "  " + item.Run.date(lang) +
				"  " + service.Printable(path.Base(item.Path))
		}
	}
	current := 4
	for {
		check := strings.ReplaceAll(lang.Text("storage.review"), "{count}", strconv.Itoa(len(marked)))
		toggle := lang.Text("storage.markAll")
		if len(marked) == len(entries) || len(marked) == maxSelection {
			toggle = lang.Text("storage.clear")
		} else if len(entries) > maxSelection {
			toggle = lang.Text("storage.batch")
		}
		reasons := strings.ReplaceAll(lang.Text("storage.issues"), "{count}", strconv.Itoa(len(skipped)))
		labels := []string{check, toggle, reasons, lang.Text("storage.back")}
		for index, label := range captions {
			prefix := "[ ] "
			if marked[index] {
				prefix = "[x] "
			}
			labels = append(labels, prefix+label)
		}
		index, err := choose(ctlterm.Choice{
			Title:   lang.Text("storage.actions."+rules.action) + " · " + check,
			Options: labels, Current: current, Navigation: lang.Text("storage.select"),
			Shortcut: reviewKey,
		})
		if err != nil {
			return err
		}
		current = index
		switch index {
		case 0:
			if len(marked) == 0 {
				current = 4
				continue
			}
			var selected []row
			for key, item := range entries {
				if marked[key] {
					selected = append(selected, item)
				}
			}
			if err := client.reviewSelection(ctx, view, rules, selected, choose); err != back {
				return err
			}
		case 1:
			clearAll := len(marked) == len(entries) || len(marked) == maxSelection
			clear(marked)
			if !clearAll {
				for key := range min(len(entries), maxSelection) {
					marked[key] = true
				}
				current = 0
			}
		case 2:
			if err := client.inspect(reasons, skipped, choose); err != back {
				return err
			}
		case 3:
			return back
		default:
			key := index - 4
			if marked[key] {
				delete(marked, key)
			} else if len(marked) < maxSelection {
				marked[key] = true
			} else if err := client.inspect(lang.Text("storage.limit"), nil, choose); err != back {
				return err
			}
		}
	}
}

// confirm показывает полные пути и размер до последнего Enter. Даже при
// закреплении действие не запускается по умолчанию или по нажатию Esc.
func (client *folderClient) confirm(op operation, rules options, selected []row, total estimate,
	choose ctlterm.ChooseFunc) error {
	lang := client.lang
	action := lang.Text("storage.actions." + rules.action)
	warning := lang.Text("storage.warning")
	if rules.action == "pin" || rules.action == "unpin" {
		warning = lang.Text("storage.marker")
	}
	details := []string{client.rootLabel(), warning}
	if rules.interrupted {
		details = append(details, interruptedPolicy(lang, op.Age))
	}
	if op.Scope == "topics" {
		details = append(details, topicPolicy(lang, op.Age, op.Keep))
	}
	for _, item := range selected {
		details = append(details, item.label(lang, rules.action))
	}
	index, err := choose(ctlterm.Choice{
		Title:   action + " · " + summary(lang, len(selected), *total.Reclaimable),
		Details: details, Options: []string{lang.Text("cleanup.cancel"), action},
		Navigation: lang.Text("navigation"), Paging: lang.Text("cleanup.navigation"),
	})
	if err != nil {
		return err
	}
	if index != 1 {
		return back
	}
	return nil
}
