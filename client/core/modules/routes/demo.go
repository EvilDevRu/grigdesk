package routes

import (
	"fmt"
	"slices"
	"strings"
	"sync"

	"grigdesk.local/tools/client/core/platform/api"
)

type sampleProject struct {
	published string
	change    string
	draft     string
	revision  int64
}

var examples = struct {
	sync.Mutex
	projects map[string]*sampleProject
	tasks    map[string]string
}{
	projects: make(map[string]*sampleProject),
	tasks:    make(map[string]string),
}

var sampleNames = map[string]string{
	"plan":        "План",
	"gate_plan":   "Согласование",
	"repro":       "Повтор сбоя",
	"diagnose":    "Диагностика",
	"gate_cause":  "Согласование",
	"red":         "Новый тест",
	"implement":   "Исправление",
	"verify":      "Тесты",
	"review":      "Ревью",
	"recheck":     "Повтор тестов",
	"browser":     "В браузере",
	"gate_accept": "Приёмка",
	"ship":        "Коммит",
}

func sampleEnvironment(profile string) *Environment {
	switch profile {
	case "harbor":
		return &Environment{Workspace: "shared", Stand: "services"}
	case "studio", "north":
		return &Environment{Workspace: "isolated", Stand: "none"}
	default:
		return &Environment{Workspace: "isolated", Stand: "services"}
	}
}

// Маршруты примера заданы отдельно от рабочих данных. Каждый исход,
// в том числе повтор и завершение, присутствует и в списке, и в схеме.
func sampleRoute(id, title string, steps ...string) Route {
	r := Route{ID: id, Title: title, Entry: steps[0]}
	for i, name := range steps {
		column := i % 5
		if (i/5)%2 == 1 {
			column = 4 - column
		}
		node := Step{
			ID:         name,
			Origin:     name,
			Scope:      "route",
			Label:      sampleNames[name],
			Kind:       "agent",
			Key:        strings.ToUpper(name),
			Point:      []float64{float64(column), float64(i / 5)},
			Browser:    name == "browser",
			Filesystem: "state-only",
		}
		switch name {
		case "verify", "recheck":
			node.Kind = "code"
			node.Command = "tests"
		case "gate_plan", "gate_cause", "gate_accept":
			node.Kind = "human"
		case "implement", "red", "ship":
			node.Filesystem = "workspace-write"
		}
		r.Nodes = append(r.Nodes, node)
		link := Transition{Source: name, Channel: "on", Outcome: "done", Action: "next"}
		if node.Kind == "human" {
			link.Outcome = "approved"
		}
		if i+1 < len(steps) {
			link.Target = steps[i+1]
			r.Edges = append(r.Edges, []string{name, link.Target, "", "plain", ""})
		} else {
			link.Action = "stop"
			link.Target = "r:" + id + ":stop:done"
		}
		r.Transitions = append(r.Transitions, link)
	}
	for i, node := range r.Nodes {
		back := map[string]string{
			"verify":      "implement",
			"recheck":     "implement",
			"review":      "implement",
			"gate_accept": "implement",
			"gate_plan":   "plan",
			"gate_cause":  "diagnose",
		}[node.ID]
		at := slices.Index(steps, back)
		if at < 0 || at >= i {
			continue
		}
		outcome := "failed"
		if node.Kind == "human" {
			outcome = "rejected"
		}
		r.Edges = append(r.Edges, []string{node.ID, back, outcome, "fail", ""})
		r.Transitions = append(r.Transitions, Transition{
			Source:  node.ID,
			Channel: "on",
			Outcome: outcome,
			Action:  "rewind",
			Target:  back,
			Reset:   steps[at : i+1],
		})
	}
	return r
}

// Профили демонстрируют общий и изолированный стенды, библиотеку
// без интерфейса и вариант с проверкой сайта при отсутствии стенда.
func (s *sampleProject) book(profile string, edit bool) *Book {
	b := &Book{
		Profile:      profile,
		Current:      fmt.Sprintf("%064x", s.revision+1),
		Capabilities: strings.Repeat("b", 64),
		Source:       Source{Mode: "editor", Revision: 1},
		Commands:     []Command{{ID: "tests", Label: "make test"}},
	}
	if profile == "north" {
		b.Commands[0].Label = "go test ./..."
	}
	if s.draft != "" {
		b.Latest = &Draft{ID: s.draft, Revision: 2, Source: 1, Base: b.Current}
	}
	selected := s.published
	if edit {
		b.Draft = b.Latest
		selected += " " + s.change
	}
	debug := []string{"repro", "diagnose"}
	if strings.Contains(selected, "cause") {
		debug = append(debug, "gate_cause")
	}
	debug = append(debug, "implement", "verify", "review", "recheck")
	if profile != "north" {
		debug = append(debug, "browser")
	}
	debug = append(debug, "gate_accept", "ship")
	b.Rows = []Route{
		sampleRoute("debug", "Исправление ошибки", debug...),
		sampleRoute("small", "Небольшая правка", "implement", "verify", "gate_accept"),
		sampleRoute("feature", "Новая функция",
			"plan", "gate_plan", "implement", "verify", "review", "gate_accept"),
	}
	if strings.Contains(selected, "test-first") {
		b.Rows = append(b.Rows, sampleRoute("test-first", "Сначала тест",
			"red", "implement", "verify", "gate_accept"))
	}
	if b.Draft != nil {
		change := Change{ID: "debug", Kind: "changed", Added: []string{"gate_cause"}, Transitions: true}
		if s.change == "test-first" {
			change = Change{ID: "test-first", Kind: "added"}
		}
		b.Changes = []Change{change}
		rev := b.identity()
		b.Review = &rev
	}
	return b
}

func (b *Book) exampleOptions(t Task) *Options {
	options := &Options{
		Task:          t.ID,
		Source:        t.Source,
		Profile:       b.Profile,
		Profiles:      []string{"atlas", "north", "harbor", "studio"},
		Choices:       map[string]RouteOption{},
		DefaultRoute:  "debug",
		Suggested:     &Suggestion{Route: "debug", Reason: "Сначала воспроизведём сбой и проверим причину."},
		Hash:          b.Current,
		Stamp:         strings.Repeat("d", 64),
		AutoStart:     true,
		OnConveyor:    examples.tasks[t.ID] == t.Source,
		Runners:       []string{"codex", "claude"},
		DefaultRunner: "codex",
		Repositories:  []Repository{{Name: "catalog", Branch: "main"}},
	}
	for _, row := range b.Rows {
		options.Routes = append(options.Routes, row.ID)
		choice := RouteOption{Title: row.Title, Delivery: "disabled"}
		if row.ID == "debug" {
			choice.Delivery = "publish"
		}
		options.Choices[row.ID] = choice
	}
	return options
}

// В демо доступны только подготовленные примеры правок, без имитации
// свободного разговора с агентом. Изменения живут до закрытия клиента.
func (c client) example() Reply {
	examples.Lock()
	defer examples.Unlock()

	if c.Profile == "" {
		c.Profile = "atlas"
	}
	if examples.projects[c.Profile] == nil {
		examples.projects[c.Profile] = &sampleProject{}
	}
	state := examples.projects[c.Profile]
	book := state.book(c.Profile, c.Draft != "")
	if c.Draft != "" && c.Draft != state.draft || c.Catalog != "" && c.Catalog != book.Current {
		return Reply{Error: "routeChanged"}
	}

	switch c.Kind {
	case "list":
		return Reply{Book: book, Environment: sampleEnvironment(c.Profile)}
	case "sample":
		if c.Route != "cause" && c.Route != "test-first" {
			return Reply{Error: "invalid"}
		}
		state.change = c.Route
		state.draft = api.OperationID()
		return Reply{Book: state.book(c.Profile, true), Environment: sampleEnvironment(c.Profile)}
	case "publish":
		if !c.reviewed() || book.Review == nil || *book.Review != *c.Review {
			return Reply{Error: "routeChanged"}
		}
		state.published += " " + state.change
		state.revision++
		state.draft = ""
		return Reply{Result: "committed"}
	case "options", "launch":
		if c.Task == nil {
			return Reply{Error: "invalid"}
		}
		if owner := examples.tasks[c.Task.ID]; owner != "" && owner != c.Task.Source {
			return Reply{Error: "routeTaskChanged"}
		}
		options := book.exampleOptions(*c.Task)
		if c.Kind == "options" {
			return Reply{Options: options}
		}
		if c.Launch == nil || c.Launch.AutoStart == nil || !c.canLaunch(options) ||
			c.start == nil || c.check == nil || c.check(c.ctx, 0, *c.Task) != "" {
			return Reply{Error: "routeTaskChanged"}
		}
		row := book.Rows[slices.Index(options.Routes, c.Route)]
		attempt := c.start(*c.Task, c.Profile, row)
		if attempt == "" {
			return Reply{Error: "routeOnPipeline"}
		}
		examples.tasks[c.Task.ID] = c.Task.Source
		return Reply{Result: "launched", Attempt: attempt}
	}
	return Reply{Error: "invalid"}
}
