package pipeline

import (
	"slices"
	"strings"

	"grigdesk.local/tools/client/core/internal/linechanges"
)

type Event struct {
	TS    string `json:"ts"`
	Event string `json:"event"`
}

type Action struct {
	Name   string `json:"name"`
	Type   string `json:"type"`
	TS     string `json:"ts"`
	Desc   string `json:"desc"`
	Text   string `json:"text"`
	Status string `json:"status"`
}

type Journal struct {
	Tail []Event `json:"tail"`
	Age  *int64  `json:"journalAgeSec"`
	Tool string  `json:"silentTool"`
	Live struct {
		Model   string   `json:"model"`
		Actions []Action `json:"actions"`
	} `json:"live"`
}

type File struct {
	Repo       string              `json:"repo"`
	Path       string              `json:"path"`
	OldPath    string              `json:"oldPath"`
	Status     string              `json:"status"`
	Add        int                 `json:"add"`
	Del        int                 `json:"del"`
	Binary     bool                `json:"binary"`
	TooBig     bool                `json:"tooBig"`
	OldContent string              `json:"oldContent"`
	NewContent string              `json:"newContent"`
	Blocks     []linechanges.Block `json:"blocks"`
}

type Changes struct {
	Files    []File   `json:"files"`
	Branches []string `json:"branches"`
	Failed   []string `json:"failed"`
	Add      int      `json:"add"`
	Del      int      `json:"del"`
}

// Файлы запрашиваем отдельно от графа. Содержимое с другого захода
// не должно оказаться в подтверждении открытых ворот.
func (c connection) extra() Page {
	var page Page
	switch c.Kind {
	case "document":
		page = c.document()
	case "changes":
		page = c.changes()
	case "journal":
		var log Journal
		if failure := c.get(c.path()+"/activity", &log); failure != "" {
			return Page{Error: failure}
		}
		if log.Tail == nil {
			return Page{Error: "invalid"}
		}
		page.Journal = &log
	case "discussion":
		return c.discussion()
	}
	if page.Error == "" && c.Revision != "" {
		if _, failure := c.verify(); failure != "" {
			return Page{Error: failure}
		}
	}
	return page
}

// Отпечаток вычисляется до отрисовки или переноса строк, включая
// завершающий перевод строки и пробелы в исходном Markdown.
func (c connection) document() Page {
	names := []string{"plan", "recon", "diag", "ship", "report", "audit", "review"}
	if !slices.Contains(names, c.Document) {
		return Page{Error: "invalid"}
	}
	var reply struct{ Text *string }
	if failure := c.get(c.path()+"/doc/"+c.Document, &reply); failure != "" {
		return Page{Error: failure}
	}
	if reply.Text == nil {
		return Page{Error: "invalid"}
	}
	return Page{
		Text:  *reply.Text,
		Basis: basisHash(*reply.Text),
	}
}

// В ответ входят только имена репозиториев и относительные пути.
// Ошибка одного репозитория не делает его чистым и не скрывает остальные.
func (c connection) changes() Page {
	var reply struct {
		Repos []struct {
			Name   string
			Branch string
			Error  string
			Files  []File
		}
	}
	if failure := c.get(c.path()+"/diff", &reply); failure != "" {
		return Page{Error: failure}
	}
	if reply.Repos == nil {
		return Page{Error: "invalid"}
	}

	diff := &Changes{Files: []File{}}
	for _, repo := range reply.Repos {
		if repo.Error != "" || repo.Files == nil {
			diff.Failed = append(diff.Failed, repo.Name)
			continue
		}
		if repo.Branch != "" && !slices.Contains(diff.Branches, repo.Branch) {
			diff.Branches = append(diff.Branches, repo.Branch)
		}
		for _, file := range repo.Files {
			if file.Path == "" || file.Add < 0 || file.Del < 0 {
				return Page{Error: "invalid"}
			}
			if c.ctx.Err() != nil {
				return Page{Error: "offline"}
			}
			file.Repo = repo.Name
			file.prepare()
			diff.Add += file.Add
			diff.Del += file.Del
			diff.Files = append(diff.Files, file)
		}
	}
	return Page{Changes: diff}
}

// Число коротких строк может быть велико даже для маленького ответа.
// Двоичные файлы и неподъёмные для сравнения версии оставляем в статистике.
func (f *File) prepare() {
	f.Blocks = nil
	if strings.Count(f.OldContent, "\n")+strings.Count(f.NewContent, "\n") > 200000 {
		f.TooBig = true
	}
	if f.Binary || f.TooBig {
		f.OldContent = ""
		f.NewContent = ""
		return
	}

	f.Blocks = linechanges.Blocks(f.OldContent, f.NewContent)
}
