package routes

import (
	"net/url"
	"regexp"
	"slices"
	"strings"
)

type Task struct {
	Driver      string `json:"driver"`
	Source      string `json:"source"`
	ID          string `json:"id"`
	Generation  *int64 `json:"generation"`
	Title       string `json:"title"`
	Description string `json:"description"`
	GroupID     string `json:"groupId"`
}

type Suggestion struct {
	Route  string `json:"route"`
	Reason string `json:"reason"`
	Depth  string `json:"depth"`
}

type RouteOption struct {
	Title      string `json:"title"`
	Delivery   string `json:"deliveryMode"`
	Instrument bool   `json:"instrumentationRequired"`
}

type Repository struct {
	Name   string `json:"name"`
	Branch string `json:"targetBranch"`
}

type Scope struct {
	Criteria []string `json:"criteria"`
	Skip     []string `json:"skip"`
}

type Diagnosis struct {
	Kind   string `json:"kind"`
	Signal string `json:"signal"`
}

type Options struct {
	Task          string                 `json:"task"`
	Source        string                 `json:"source"`
	Profile       string                 `json:"profile"`
	Profiles      []string               `json:"profiles"`
	Routes        []string               `json:"routes"`
	Choices       map[string]RouteOption `json:"routeOptions"`
	Repositories  []Repository           `json:"repositories"`
	Runners       []string               `json:"runners"`
	DefaultRunner string                 `json:"defaultRunner"`
	DefaultRoute  string                 `json:"defaultRoute"`
	Suggested     *Suggestion            `json:"routeSuggestion"`
	Scope         Scope                  `json:"scopeSuggestion"`
	Files         []string               `json:"instrumentationSuggestions"`
	Diagnosis     Diagnosis              `json:"diagnosisSuggestion"`
	OnConveyor    bool                   `json:"onConveyor"`
	Running       bool                   `json:"running"`
	ReadOnly      bool                   `json:"readOnly"`
	Hash          string                 `json:"catalogHash"`
	Stamp         string                 `json:"expectedLaunch"`
	AutoStart     bool                   `json:"autoStart"`
	Problem       string                 `json:"profileContractError"`
	TaskComment   bool                   `json:"taskComment"`
	Error         string                 `json:"error,omitempty"`
	Message       string                 `json:"message,omitempty"`
}

var driverID = regexp.MustCompile(`^[a-z][a-z0-9]*(-[a-z0-9]+)*$`)

func (task Task) valid() bool {
	driver, scope, ok := strings.Cut(task.Source, "@")
	return ok && driver == task.Driver && driver != "own" && len(driver) <= 41 &&
		driverID.MatchString(driver) &&
		digest.MatchString(scope) && taskNumber.MatchString(task.ID) &&
		task.Generation != nil && *task.Generation >= 0
}

// Для трекеров с одинаковыми номерами всегда передаём полный source.
// Выбор профиля оставляем серверу, пока человек не заменил его явно.
func (c client) options() Reply {
	if c.Task == nil {
		return Reply{Error: "invalid"}
	}
	query := url.Values{}
	query.Set("source", c.Task.Source)
	query.Set("stamp", "1")
	if c.Profile != "" {
		query.Set("profile", c.Profile)
	}
	var opt Options
	path := "/api/tasks/" + c.Task.ID + "/launch-options?" + query.Encode()
	if reply := c.request(path, nil, &opt); reply.Error != "" {
		return reply
	}

	if opt.Task != c.Task.ID || opt.Source != "" && opt.Source != c.Task.Source ||
		!profileID.MatchString(opt.Profile) ||
		c.Profile != "" && c.Profile != opt.Profile || !slices.Contains(opt.Profiles, opt.Profile) {
		return Reply{Error: "routeTaskChanged"}
	}
	if opt.Error != "" || opt.ReadOnly || opt.OnConveyor || opt.Running {
		opt.Stamp = ""
		return Reply{Options: &opt}
	}
	if opt.Stamp == "" {
		return Reply{Error: "routeOldServer"}
	}
	if opt.Source != c.Task.Source || !opt.valid() {
		return Reply{Error: "invalid"}
	}

	var prefs struct{ PipelineAutoStart *bool }
	if reply := c.request("/api/settings/prefs", nil, &prefs); reply.Error != "" {
		return reply
	}
	opt.AutoStart = prefs.PipelineAutoStart == nil || *prefs.PipelineAutoStart
	return Reply{Options: &opt}
}

// Подсказка допустима только от подтверждённого каталога. Нельзя
// переносить прежний выбор на другую ревизию или на соседний проект.
func (o Options) valid() bool {
	if !digest.MatchString(o.Hash) || !digest.MatchString(o.Stamp) ||
		!slices.Contains(o.Routes, o.DefaultRoute) ||
		o.Suggested != nil && !slices.Contains(o.Routes, o.Suggested.Route) {
		return false
	}
	for _, id := range o.Routes {
		if _, ok := o.Choices[id]; !ok || !entityID.MatchString(id) {
			return false
		}
	}
	return true
}
