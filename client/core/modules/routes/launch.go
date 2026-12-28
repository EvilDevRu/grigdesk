package routes

import (
	"reflect"
	"regexp"
	"slices"
	"strings"
)

type Launch struct {
	Stamp       string
	AutoStart   *bool
	Runner      string
	Criteria    []string
	Files       []string
	Diagnosis   Diagnosis
	Environment *Environment
	Command     string
}

type acknowledgement struct {
	Outcome  string
	Profile  string
	Route    string
	Attempt  string
	Warnings []string
	Identity *struct {
		Profile     string
		Route       string
		Attempt     string
		CatalogHash string
	}
}

var attemptID = regexp.MustCompile(`^a_[a-f0-9]{32}$`)

// Ветки сдачи остаются у профиля. Выбранный пользовательский исполнитель
// и файлы диагностики допускаются только в области этой формы.
func (c client) canLaunch(o *Options) bool {
	l := c.Launch
	if o.Error != "" || o.Problem != "" || o.OnConveyor || o.Running || o.ReadOnly ||
		o.Hash != c.Catalog || o.Stamp != l.Stamp || o.AutoStart != *l.AutoStart ||
		!slices.Contains(o.Routes, c.Route) || l.Runner != "" && !slices.Contains(o.Runners, l.Runner) {
		return false
	}

	choice := o.Choices[c.Route]
	if choice.Delivery == "publish" {
		if len(o.Repositories) == 0 || slices.ContainsFunc(o.Repositories, func(repo Repository) bool {
			return strings.TrimSpace(repo.Branch) == ""
		}) {
			return false
		}
	} else if choice.Delivery != "disabled" {
		return false
	}
	if choice.Instrument {
		return len(l.Files) > 0 && len(l.Files) <= 64 &&
			slices.Contains([]string{"functional", "performance", "data", "integration"}, l.Diagnosis.Kind)
	}
	return len(l.Files) == 0 && l.Diagnosis == (Diagnosis{})
}

// Пользователь может выбрать уже объявленную проверку проекта. Она остаётся
// узлом графа, произвольные команды и параметры среды в запуск не передаём.
func (c client) checkEnvironment() Reply {
	env, reply := c.environment()
	if reply.Error != "" {
		return reply
	}
	if !reflect.DeepEqual(env, c.Launch.Environment) {
		return Reply{Error: "routeEnvironmentChanged"}
	}
	if c.Launch.Command != "" {
		book, result := c.readBook()
		if result.Error != "" {
			return result
		}
		if !book.containsCommand(c.Route, c.Launch.Command) {
			return Reply{Error: "routeEnvironmentChanged"}
		}
	}
	return Reply{}
}

// До единственной записи подтверждаем владельца и актуальность задачи.
// Снимок параметров и hash маршрута сервер сверяет ещё раз под блокировкой.
func (c client) launch() Reply {
	l := c.Launch
	if l == nil || l.AutoStart == nil || c.Task == nil || c.check == nil || c.Draft != "" ||
		c.Route == "" || c.Catalog == "" || !digest.MatchString(l.Stamp) ||
		strings.TrimSpace(c.Task.Title) == "" {
		return Reply{Error: "invalid"}
	}

	reply := c.options()
	if reply.Error != "" {
		return reply
	}
	if reply.Options == nil || !c.canLaunch(reply.Options) {
		return Reply{Error: "routeChanged"}
	}
	if checked := c.checkEnvironment(); checked.Error != "" {
		return checked
	}
	if failure := c.check(c.ctx, c.port, *c.Task); failure != "" {
		return Reply{Error: failure}
	}

	body := map[string]any{
		"source":              c.Task.Source,
		"profile":             c.Profile,
		"route":               c.Route,
		"title":               c.Task.Title,
		"description":         c.Task.Description,
		"acceptanceCriteria":  append([]string{}, l.Criteria...),
		"expectedCatalogHash": c.Catalog,
		"expectedLaunch":      l.Stamp,
		"autoStart":           *l.AutoStart,
	}
	if l.Runner != "" {
		body["runnerPrimary"] = l.Runner
	}
	if len(l.Files) > 0 {
		body["instrumentationFiles"] = l.Files
		body["diagnosisKind"] = l.Diagnosis.Kind
		body["diagnosisSignal"] = strings.TrimSpace(l.Diagnosis.Signal)
	}
	var ack acknowledgement
	reply = c.request("/api/tasks/"+c.Task.ID+"/launch", body, &ack)
	if reply.Error != "" && !slices.Contains([]string{"offline", "invalid", "oversized"}, reply.Error) {
		return reply
	}
	return c.confirm(ack)
}

// Фоновая постановка и подтверждённая попытка имеют разные ответы.
// Неизвестный результат не означает, что безопасно запустить задачу повторно.
func (c client) confirm(ack acknowledgement) Reply {
	if ack.Outcome == "already_running" {
		return Reply{Error: "routeOnPipeline"}
	}
	if ack.Profile != c.Profile || ack.Route != c.Route {
		return Reply{Error: "routeUnknownLaunch"}
	}
	if ack.Outcome == "started" {
		return Reply{Result: ack.Outcome, Warnings: ack.Warnings}
	}

	id := ack.Identity
	if id == nil || !attemptID.MatchString(ack.Attempt) || id.Attempt != ack.Attempt ||
		id.Profile != c.Profile || id.Route != c.Route || id.CatalogHash != c.Catalog ||
		ack.Outcome != "created" && ack.Outcome != "launched" {
		return Reply{Error: "routeUnknownLaunch"}
	}
	return Reply{Result: ack.Outcome, Attempt: ack.Attempt, Warnings: ack.Warnings}
}
