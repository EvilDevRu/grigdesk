package editor

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"

	"grigdesk.local/tools/client/core/internal/linechanges"
)

type demoBackup struct {
	info    recovery
	before  files
	after   string
	expires time.Time
}

// Виртуальная копия учитывает буквальные правила, добавленные из меню.
// Отслеживаемые изменения остаются видны при любом содержимом .gitignore.
func (c *checkout) workChanges() []change {
	rows := changes(c.staged, c.work)
	rules := strings.Split(c.work[".gitignore"], "\n")
	for rule := range c.localRules {
		rules = append(rules, rule)
	}

	return slices.DeleteFunc(rows, func(row change) bool {
		if row.Status != "A" {
			return false
		}
		name := demoRule(row.Path)
		for _, rule := range rules {
			if name == rule || strings.HasSuffix(rule, "/") && strings.HasPrefix(name, rule) {
				return true
			}
		}
		return false
	})
}

// Правила задают одно буквальное имя от корня репозитория.
// Символы шаблонов и пробелы экранируются так же, как при записи на сервере.
func demoRule(name string) string {
	var rule strings.Builder
	rule.WriteByte('/')
	for _, ch := range name {
		if strings.ContainsRune("\\*?[]!# ", ch) {
			rule.WriteByte('\\')
		}
		rule.WriteRune(ch)
	}
	return rule.String()
}

// Отпечаток учитывает отсутствие пустого файла. Правка посторонней
// вкладки не блокирует отмену последнего действия в учебной копии.
func (c *checkout) signature(names []string) string {
	data := make([]any, 0, len(names))
	for _, name := range names {
		value, exists := c.work[name]
		index, tracked := c.staged[name]
		data = append(data, []any{name, value, exists, index, tracked})
	}
	raw, _ := json.Marshal(data)

	return hash(c.branch + "\x00" + c.log[0].Hash + "\x00" + string(raw))
}

func (c *checkout) recoveryInfo() *recovery {
	if c.backup == nil || time.Now().After(c.backup.expires) {
		c.backup = nil
		return nil
	}
	return &c.backup.info
}

// Как на сервере, проверяем сразу весь набор. В демо восстановление
// меняет только рабочую карту, без переноса файлов в индекс.
func (c *checkout) restore(q Query) Reply {
	info := c.recoveryInfo()
	if info == nil || info.Token != q.Token || !slices.Equal(info.Paths, q.Paths) ||
		c.signature(q.Paths) != c.backup.after {
		return Reply{Error: "editorSelectionChanged"}
	}

	for name, value := range c.backup.before {
		c.work[name] = value
	}
	c.backup = nil

	return demoReply(q, receipt{OK: true})
}

// Общий обзор строим по тем же блокам, что и сравнение одного файла.
// Это текст для чтения, в индекс он никогда не отправляется.
func (c *checkout) patch(q Query) Reply {
	var output strings.Builder
	truncated := false
	for i, name := range q.Paths {
		before, after := c.staged[name], c.work[name]
		if q.Section == "staged" {
			before, after = c.head[name], c.staged[name]
		}
		if i >= 300 || output.Len()+len(before)+len(after) > 2000000 {
			truncated = true
			break
		}

		fmt.Fprintf(&output, "diff --git a/%s b/%s\n--- a/%s\n+++ b/%s\n", name, name, name, name)
		left, right := linechanges.Lines(before), linechanges.Lines(after)
		for _, block := range linechanges.Blocks(before, after) {
			fmt.Fprintf(&output, "@@ -%d,%d +%d,%d @@\n",
				block.OldStart, block.OldCount, block.NewStart, block.NewCount)
			for j := range block.OldCount {
				fmt.Fprintln(&output, "-"+strings.TrimSuffix(left[block.OldStart-1+j], "\n"))
			}
			for j := range block.NewCount {
				fmt.Fprintln(&output, "+"+strings.TrimSuffix(right[block.NewStart-1+j], "\n"))
			}
		}
	}

	result := output.String()
	return demoReply(q, patch{Patch: &result, Truncated: &truncated})
}

// Правило для каталога имеет завершающий слеш. В локальном варианте
// содержимое файлов вообще не меняется, в общем виден новый .gitignore.
func (c *checkout) ignore(q Query, token string) Reply {
	rules := ignoreRules{Token: token, Paths: q.Paths, Target: q.Target}
	if q.Directory != "" {
		rules.Paths = []string{q.Directory}
		rules.Rules = []string{demoRule(q.Directory) + "/"}
	} else {
		for _, name := range q.Paths {
			rules.Rules = append(rules.Rules, demoRule(name))
		}
	}

	if q.Kind == "ignore-preview" {
		return demoReply(q, rules)
	}
	if token != q.Token {
		return Reply{Error: "editorSelectionChanged"}
	}

	if q.Target == "local" {
		for _, rule := range rules.Rules {
			c.localRules[rule] = true
		}
	} else {
		c.work[".gitignore"] += strings.Join(rules.Rules, "\n") + "\n"
	}

	return demoReply(q, receipt{OK: true})
}

// Папка не захватывает соседей с тем же префиксом. Целый новый
// каталог можно удалить лишь при отсутствии записей в индексе.
func (c *checkout) selection(q Query) Reply {
	if q.Kind == "action-restore" {
		return c.restore(q)
	}
	if q.Kind == "patch" {
		return c.patch(q)
	}

	rows := c.workChanges()
	if q.Section == "staged" {
		rows = changes(c.head, c.staged)
	}
	if q.Directory != "" {
		for name := range c.staged {
			if strings.HasPrefix(name, q.Directory+"/") {
				return Reply{Error: "editorProtectedFolder"}
			}
		}
	}

	eligible := []change{}
	names := []string{}
	for _, row := range rows {
		if q.Directory != "" && !strings.HasPrefix(row.Path, q.Directory+"/") ||
			q.Directory == "" && !slices.Contains(q.Paths, row.Path) {
			continue
		}
		if q.Section != "staged" && (row.Status == "A") != (q.Section == "untracked") {
			return Reply{Error: "editorSelectionChanged"}
		}
		eligible = append(eligible, row)
		names = append(names, row.Path)
	}
	if len(names) == 0 || q.Directory == "" && len(names) != len(q.Paths) {
		return Reply{Error: "editorSelectionChanged"}
	}
	if q.Action == "delete-new-dir" {
		for name := range c.work {
			if strings.HasPrefix(name, q.Directory+"/") && !slices.Contains(names, name) {
				return Reply{Error: "editorProtectedFolder"}
			}
		}
	}

	token := hash(q.Root + q.Action + q.Section + q.Directory + q.Target + c.signature(names))
	if q.Kind == "ignore" || q.Kind == "ignore-preview" {
		return c.ignore(q, hash(token+c.work[".gitignore"]))
	}
	if q.Kind == "action-preview" {
		return demoReply(q, selectionPreview{
			Token:    token,
			Section:  q.Section,
			Eligible: eligible,
			Excluded: []skipped{},
		})
	}
	if q.Token != token {
		return Reply{Error: "editorSelectionChanged"}
	}

	return c.applySelection(q, names, eligible)
}

// При снятии нового файла с индекса он остаётся в рабочей копии.
// Снимок для отмены нужен только при изменении самих файлов.
func (c *checkout) applySelection(q Query, names []string, eligible []change) Reply {
	before := files{}
	for _, name := range names {
		switch q.Action {
		case "stage":
			c.staged[name] = c.work[name]
		case "unstage":
			if value, ok := c.head[name]; ok {
				c.staged[name] = value
			} else {
				delete(c.staged, name)
			}
		case "discard":
			before[name] = c.work[name]
			c.work[name] = c.staged[name]
		case "clean-new", "delete-new-dir":
			before[name] = c.work[name]
			delete(c.work, name)
		}
	}

	if len(before) != 0 {
		c.backup = &demoBackup{
			info:    recovery{Paths: names, Token: hash(q.Token + time.Now().String())},
			before:  before,
			after:   c.signature(names),
			expires: time.Now().Add(time.Hour),
		}
	}

	ok := true
	return demoReply(q, selectionResult{
		OK:          &ok,
		Completed:   eligible,
		Failed:      []skipped{},
		Unattempted: []change{},
	})
}
