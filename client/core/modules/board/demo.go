package board

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"strconv"
	"sync"
	"time"
)

//go:embed demo.json
var examples []byte

type exampleTask struct {
	Task
	Position                 int
	Day                      *int
	Hour                     int
	Favorite, Fresh, Shelved bool
	Discussion               []Comment
	Report                   Analysis
}

type exampleBoard struct {
	Driver
	Source   string
	Groups   []Group
	Users    []Group
	Tasks    []exampleTask
	Personal Personal
}

var demo = sync.OnceValue(newExample)
var demoLock sync.Mutex

// Та же проекция, что у серверного запроса. Для демонстрации берём
// текущее состояние задач после всех команд, выполненных в этом окне.
func exampleTimers() Page {
	demoLock.Lock()
	defer demoLock.Unlock()
	rows := []timerRow{}
	for _, board := range demo() {
		for _, task := range board.Tasks {
			if board.Capabilities.Timer && task.TimerKnown && task.Running {
				rows = append(rows, timerRow{
					Driver:     board.ID,
					Name:       board.Name,
					Generation: board.Generation,
					Source:     board.Source,
					ID:         task.ID,
					Key:        task.Key,
					Title:      task.Title,
					Started:    task.Started,
					Elapsed:    task.Elapsed,
				})
			}
		}
	}

	return Page{Rows: rows}
}

// В автономном режиме даты отсчитываются от запуска. Изменения хранятся
// только в процессе клиента, ни одна команда не доходит до рабочего сервера.
func newExample() []exampleBoard {
	var boards []exampleBoard
	if err := json.Unmarshal(examples, &boards); err != nil {
		panic(err)
	}
	now := time.Now()
	for i := range boards {
		b := &boards[i]
		b.Generation = new(int64)
		b.Source = fmt.Sprintf("%s@%064x", b.ID, i+1)
		b.Personal = Personal{
			Favorites: &Marks{IDs: map[string]bool{}},
			Shelf:     &Marks{IDs: map[string]bool{}},
			Seen:      &Marks{IDs: map[string]bool{}},
		}
		for j := range b.Tasks {
			t := &b.Tasks[j]
			t.TimerKnown = true
			t.Created = now.Add(-time.Duration(t.Position+1) * time.Hour).Format(time.RFC3339)
			if t.Day != nil {
				date := now.AddDate(0, 0, *t.Day)
				t.Deadline = date.Format(time.DateOnly)
				if t.Hour > 0 {
					t.Deadline += fmt.Sprintf("T%02d:00:00", t.Hour)
				}
				t.Overdue = *t.Day < 0
			}
			if t.Kind == "running" {
				t.Running = true
				t.Started = now.Unix() - 1458
			}
			if t.Shelved {
				b.Personal.Shelf.IDs[t.ID] = true
			}
			if t.Favorite {
				b.Personal.Favorites.IDs[t.ID] = true
			}
			if !t.Fresh {
				b.Personal.Seen.IDs[t.ID] = true
			}
			for k := range t.Discussion {
				t.Discussion[k].Time = now.Add(time.Duration(k-4) * time.Hour).Format(time.RFC3339)
			}
		}
	}
	return boards
}

// Возвращаем только описания подключений в заданном порядке.
// Карточки и отметки запрашиваются отдельно, как при работе с сервером.
func exampleCatalog() Page {
	demoLock.Lock()
	defer demoLock.Unlock()
	var rows []Driver
	for _, b := range demo() {
		rows = append(rows, b.Driver)
	}
	return Page{Rows: rows, Default: rows[0].ID}
}

// Копии нужны и в примере: сериализация для C ABI идёт уже после выхода
// из критической секции и может совпасть с изменением другой вкладки.
func (b *exampleBoard) marks() *Personal {
	copySet := func(m *Marks) *Marks {
		return &Marks{Revision: m.Revision, IDs: maps.Clone(m.IDs)}
	}
	return &Personal{
		Favorites: copySet(b.Personal.Favorites),
		Seen:      copySet(b.Personal.Seen),
		Shelf:     copySet(b.Personal.Shelf),
	}
}

// Пример использует те же адреса и ограничения команд, что сетевой режим.
// Состояние разных досок с одинаковым номером задачи остаётся независимым.
func example(q Query) Page {
	demoLock.Lock()
	defer demoLock.Unlock()
	for i := range demo() {
		b := &demo()[i]
		if b.ID != q.Driver || *q.Generation != *b.Generation {
			continue
		}
		if q.Kind == "createOptions" {
			return Page{
				Source:       b.Source,
				Capabilities: &b.Capabilities,
				Groups:       b.Groups,
				Users:        b.Users,
			}
		}
		if q.Kind != "list" && q.Source != b.Source {
			continue
		}
		if q.Kind == "list" {
			rows := make([]Task, 0, len(b.Tasks))
			for _, t := range b.Tasks {
				row := t.Task
				row.Checks, row.Description = nil, ""
				rows = append(rows, row)
			}
			return Page{Rows: rows, Source: b.Source, Capabilities: &b.Capabilities, Personal: b.marks()}
		}
		if !b.Capabilities.permits(q.Kind) || !q.canAssign(b.Capabilities) {
			return Page{Error: "boardUnsupported"}
		}
		switch q.Kind {
		case "groups":
			return Page{Rows: b.Groups}
		case "create":
			return b.create(q)
		}
		for j := range b.Tasks {
			if b.Tasks[j].ID == q.ID {
				return b.apply(q, &b.Tasks[j])
			}
		}
	}
	return Page{Error: "expired"}
}

// Список проектов относится к одному источнику. Самостоятельно созданная
// задача сразу считается просмотренной в этом же процессе.
func (b *exampleBoard) create(q Query) Page {
	t := Task{
		ID: strconv.Itoa(2000 + len(b.Tasks)), Title: q.Title, Description: q.Text,
		Created: time.Now().Format(time.RFC3339), Roles: []string{"mine"},
		Kind: "todo", Status: "К выполнению", Responsible: "Вы", TimerKnown: true,
	}
	if q.Group != "" {
		for _, g := range b.Groups {
			if g.ID == q.Group {
				t.GroupID, t.Project = g.ID, g.Name
			}
		}
		if t.GroupID == "" {
			return Page{Error: "invalid"}
		}
	}
	if q.Meeting != nil && q.Meeting.Responsible != "" {
		for _, user := range b.Users {
			if user.ID == q.Meeting.Responsible {
				t.Responsible = user.Name
			}
		}
	}
	b.Tasks = append(b.Tasks, exampleTask{Task: t})
	b.Personal.Seen.IDs[t.ID] = true
	b.Personal.Seen.Revision++
	return Page{ID: t.ID, Changed: true}
}

// Выполняем действие на копии демонстрационных данных в памяти.
// Чтение возвращает снимки без общих с последующей записью срезов.
func (b *exampleBoard) apply(q Query, t *exampleTask) Page {
	now := time.Now()
	switch q.Kind {
	case "detail":
		row := t.Task
		row.Checks = slices.Clone(t.Checks)
		return Page{Task: &row, Capabilities: &b.Capabilities}
	case "comments":
		return Page{Rows: append([]Comment{}, t.Discussion...)}
	case "analysis":
		report := t.Report
		return Page{Analysis: &report}
	case "favorite", "shelf", "seen":
		p := b.Personal
		marks := map[string]*Marks{"favorite": p.Favorites, "shelf": p.Shelf, "seen": p.Seen}[q.Kind]
		marks.Revision++
		marks.IDs[t.ID] = q.Value || q.Kind == "seen"
		return Page{Personal: b.marks(), Changed: true}
	case "analyze":
		t.Report = Analysis{State: "done", Complexity: 3, Risk: 2, Route: "feature",
			Summary: "Проверить основной сценарий и добавить тесты для граничных случаев."}
	case "comment":
		t.Discussion = append(t.Discussion, Comment{Author: "Вы", Text: q.Text, Time: now.Format(time.RFC3339)})
	case "check":
		for i, check := range t.Checks {
			if check.ID == q.Item && check.Depth != 0 {
				t.Checks[i].Complete = q.Value
				return Page{Changed: true}
			}
		}
		return Page{Error: "invalid"}
	case "start":
		t.Running, t.Started = true, now.Unix()-t.Elapsed
		t.Kind, t.Status = "running", "В работе"
	case "pause", "stop":
		t.Elapsed = max(0, now.Unix()-t.Started)
		t.Running, t.Started = false, 0
		t.Kind, t.Status = "in_progress", "В работе"
	case "complete", "approve":
		t.Running, t.Started = false, 0
		t.Kind, t.Status = "done", "Завершена"
	case "renew", "disapprove":
		t.Kind, t.Status = "todo", "К выполнению"
	default:
		return Page{Error: "invalid"}
	}
	return Page{Changed: true}
}

// Отложенные примеры показываем в панели независимо от фильтров.
// Держим ту же блокировку, что при изменении отметок на доске.
func exampleShelf() Page {
	demoLock.Lock()
	defer demoLock.Unlock()
	rows := []shelfRow{}
	for _, board := range demo() {
		for _, t := range board.Tasks {
			if board.Personal.Shelf.IDs[t.ID] {
				rows = append(rows, shelfRow{Title: t.Title, Detail: board.Name + " · #" + t.ID})
			}
		}
	}
	return Page{Rows: rows}
}
