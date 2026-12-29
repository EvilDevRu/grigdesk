package cleanup

import (
	"encoding/json"
	"errors"
	"os"
	"strconv"
	"strings"
	"time"

	"grigdesk.local/tools/shared/i18n"
	"grigdesk.local/tools/utilities/ctl/internal/service"
	ctlterm "grigdesk.local/tools/utilities/ctl/internal/terminal"
)

type size struct {
	Occupied    int64 `json:"occupied"`
	Reclaimable int64 `json:"reclaimable"`
	Files       int   `json:"files"`
}

type run struct {
	size
	ID          int             `json:"id"`
	Chat        int             `json:"chat"`
	ProjectID   string          `json:"projectId,omitempty"`
	ChatBytes   int64           `json:"chatBytes"`
	ChatRuns    int             `json:"chatRuns"`
	Actions     []string        `json:"actions"`
	Title       string          `json:"title,omitempty"`
	FinishedAt  *int64          `json:"finishedAt"`
	OutcomeAt   int64           `json:"outcomeAt,omitempty"`
	Managed     bool            `json:"managed"`
	SharedCache bool            `json:"sharedCache"`
	Pinned      bool            `json:"pinned"`
	Parts       map[string]size `json:"parts"`
}

type row struct {
	Path     string  `json:"path"`
	Status   string  `json:"status"`
	Reason   *string `json:"reason"`
	Bytes    *int64  `json:"bytes"`
	Run      *run    `json:"run,omitempty"`
	TopicID  int     `json:"topicId,omitempty"`
	Selected bool    `json:"selected,omitempty"`
}

type report struct {
	Format           int    `json:"format"`
	Root             string `json:"root"`
	Machine          string `json:"machine"`
	DryRun           bool   `json:"dryRun"`
	OperationID      string `json:"operationId"`
	Scope            string `json:"scope"`
	OlderThanMS      int64  `json:"olderThanMs,omitempty"`
	Interrupted      bool   `json:"interrupted,omitempty"`
	KeepGenerations  int64  `json:"keepGenerations,omitempty"`
	Action           string `json:"action"`
	Status           string `json:"status"`
	Entries          []row  `json:"entries"`
	Selected         int    `json:"selected"`
	WouldDeleteBytes int64  `json:"wouldDeleteBytes"`
	FreedBytes       int64  `json:"freedBytes"`
	Skipped          int    `json:"skipped"`
	ErrorCount       int    `json:"errorCount"`
	Confirmation     string `json:"confirmation,omitempty"`
}

// print отделяет оценку одобренной группы от фактических байтов журнала.
// При частичном результате скрипт получает и полный документ, и ненулевой код.
func (client *folderClient) print(view page, rules options, selected []row, total estimate) error {
	op := view.Operation
	out := report{
		Format: 2, Machine: client.source.Machine, Root: client.source.Artifacts,
		DryRun: op.Kind == "preview", OperationID: op.ID, Scope: op.Scope, Action: rules.action,
		Status: op.Status, Entries: view.Rows, Selected: len(selected), ErrorCount: op.Errors,
		OlderThanMS: op.Age, KeepGenerations: op.Keep, Interrupted: op.Interrupted,
	}
	if total.Reclaimable != nil {
		out.WouldDeleteBytes = *total.Reclaimable
	}
	if out.DryRun {
		out.Confirmation = total.Confirmation
		out.Skipped = len(out.Entries) - out.Selected - out.ErrorCount
		for index, item := range out.Entries {
			out.Entries[index].Selected = out.Status == "done" && item.available(rules.action)
		}
	} else {
		out.FreedBytes = op.Bytes
		out.Skipped = op.Skipped
	}
	if rules.json {
		if err := json.NewEncoder(client.term.Stdout).Encode(out); err != nil {
			return errors.New("storage.output")
		}
	} else {
		client.show(out)
	}
	if out.Status != "done" || out.ErrorCount > 0 {
		return incomplete
	}
	return nil
}

// show выводит итог после списка. Код появляется только у успешного
// просмотра, для которого удалось получить оценку непустого выбора.
func (client *folderClient) show(out report) {
	say := client.term.Say
	if input, ok := client.term.Stdin.(*os.File); ok && client.term.Screen != nil {
		columns, _ := ctlterm.Size(int(input.Fd()))
		say = func(line string) int {
			for _, part := range ctlterm.Wrap(line, min(80, columns)) {
				client.term.Say(part)
			}
			return 0
		}
	}
	lang := client.lang
	say(client.rootLabel())
	say(lang.Text("storage.actions." + out.Action))
	if out.Interrupted {
		say(interruptedPolicy(lang, out.OlderThanMS))
	}
	if out.Scope == "topics" {
		say(topicPolicy(lang, out.OlderThanMS, out.KeepGenerations))
	}
	for _, item := range out.Entries {
		say("  " + item.label(lang, out.Action))
	}
	if out.Status != "done" {
		say(lang.Text("storage.incomplete"))
	}
	if out.DryRun {
		if out.Confirmation != "" {
			say(summary(lang, out.Selected, out.WouldDeleteBytes))
			say(lang.Text("storage.apply") + " --apply " + out.Confirmation)
		} else if out.Status == "done" && out.Selected == 0 {
			say(summary(lang, 0, 0))
			say(lang.Text("storage.empty"))
		}
	} else {
		say(strings.ReplaceAll(lang.Text("storage.freed"), "{size}", formatInventorySize(out.FreedBytes, lang)))
		say(strings.ReplaceAll(lang.Text("storage.operation"), "{id}", out.OperationID))
	}
	if out.Skipped > 0 {
		say(strings.ReplaceAll(lang.Text("storage.skipped"), "{count}", strconv.Itoa(out.Skipped)))
	}
	if out.ErrorCount > 0 {
		say(strings.ReplaceAll(lang.Text("cleanup.errors"), "{count}", strconv.Itoa(out.ErrorCount)))
	}
}

func (client *folderClient) rootLabel() string {
	root := client.source.Machine + " · " + client.source.Artifacts
	return strings.ReplaceAll(client.lang.Text("cleanup.root"), "{path}", service.Printable(root))
}

func summary(lang i18n.CLI, count int, bytes int64) string {
	format := strings.NewReplacer("{count}", strconv.Itoa(count), "{size}", formatInventorySize(bytes, lang))
	return format.Replace(lang.Text("storage.total"))
}

// ageLabel показывает именно порог принятого сервером снимка.
// Возраст встречается и в минутах, поэтому нельзя округлять его до суток.
func ageLabel(age int64) string {
	limit := strconv.FormatInt(age/60_000, 10) + "m"
	if age%86_400_000 == 0 {
		limit = strconv.FormatInt(age/86_400_000, 10) + "d"
	} else if age%3_600_000 == 0 {
		limit = strconv.FormatInt(age/3_600_000, 10) + "h"
	}
	return limit
}

func interruptedPolicy(lang i18n.CLI, age int64) string {
	return strings.ReplaceAll(lang.Text("storage.interruptedHint"), "{age}", ageLabel(age))
}

func topicPolicy(lang i18n.CLI, age, keep int64) string {
	format := strings.NewReplacer("{age}", ageLabel(age), "{keep}", strconv.FormatInt(keep, 10))
	return format.Replace(lang.Text("storage.policy"))
}

// volume показывает занятый объём одной части запуска. Для подтверждения
// используется общая оценка сервера, складывать отдельные объёмы нельзя.
func (item row) volume(action string, lang i18n.CLI) string {
	if item.Run != nil {
		if action == "temporary" || action == "cache" {
			return formatInventorySize(item.Run.Parts[action].Occupied, lang)
		}
		return formatInventorySize(item.Run.Occupied, lang)
	}
	if item.Bytes == nil {
		return "—"
	}
	return formatInventorySize(*item.Bytes, lang)
}

// label сохраняет полное имя папки для повторного выбора через CLI.
// Названия чатов и пути проходят экранирование перед выводом в терминал.
func (item row) label(lang i18n.CLI, action string) string {
	text := item.volume(action, lang) + "  " + service.Printable(item.Path)
	if item.Run != nil {
		text += "  " + item.Run.date(lang)
		if item.Run.Title != "" {
			text += "  " + service.Printable(item.Run.Title)
		}
	}
	if item.Reason != nil {
		return text + "  · " + lang.Text("cleanup.reason."+service.Printable(*item.Reason))
	}
	if item.Status != "candidate" {
		return text + "  · " + lang.Text("cleanup.status."+service.Printable(item.Status))
	}
	if !item.available(action) {
		if item.Run != nil && item.Run.Pinned {
			return text + "  · " + lang.Text("cleanup.reason.pinned")
		}
		return text + "  · " + lang.Text("storage.unavailable")
	}
	return text
}

// Время итога из истории не подменяет отсутствующую запись о закрытии.
// Для такого запуска подписываем источник даты в обоих режимах терминала.
func (entry *run) date(lang i18n.CLI) string {
	const format = "2006-01-02 15:04"
	if entry.OutcomeAt > 0 {
		return lang.Text("storage.outcome") + " " + time.UnixMilli(entry.OutcomeAt).Local().Format(format)
	}
	if entry.FinishedAt == nil {
		return "—"
	}
	return time.UnixMilli(*entry.FinishedAt).Local().Format(format)
}
