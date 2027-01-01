package pipeline

import (
	"encoding/json"
	"net/url"
	"regexp"
	"slices"
	"strings"

	"grigdesk.local/tools/client/core/platform/api"
	"grigdesk.local/tools/client/core/platform/transport"
)

const runnerAccept = "application/json; grigdesk-stage-speed=1"
const runnerEditorAccept = "application/json; grigdesk-stage-editor=1"

var (
	providerPattern  = regexp.MustCompile(`^[a-z][a-z0-9_-]{0,63}$`)
	operationPattern = regexp.MustCompile(`^[A-Za-z0-9._-]{1,128}$`)
)

type runnerIdentity struct {
	Task    string `json:"task"`
	Profile string `json:"profile"`
	Attempt string `json:"attempt"`
	Node    string `json:"node"`
	Stage   string `json:"stage"`
}

type runnerEpoch struct {
	ID    string `json:"id"`
	Epoch int64  `json:"epoch"`
}

// Пустое усилие означает явный запуск без флага. Только null возвращает
// наследование соответствующего поля от профиля.
type runnerSelection struct {
	Primary       *string `json:"primary"`
	ParametersFor string  `json:"parametersFor"`
	Model         *string `json:"model"`
	Effort        *string `json:"effort"`
	Speed         *string `json:"speed"`
}

type runnerParameters struct {
	Primary    string `json:"primary"`
	Model      string `json:"model"`
	Effort     string `json:"effort"`
	Speed      string `json:"speed"`
	SpeedIssue string `json:"speedIssue,omitempty"`
}

type runnerActual struct {
	Run          runnerEpoch `json:"run"`
	Provider     string      `json:"provider"`
	Model        string      `json:"model"`
	Effort       string      `json:"effort"`
	Speed        string      `json:"speed"`
	SpeedWarning string      `json:"speedWarning,omitempty"`
}

type runnerModel struct {
	ID         string   `json:"id"`
	Label      string   `json:"label"`
	Aliases    []string `json:"aliases"`
	Efforts    []string `json:"efforts"`
	SpeedModes []string `json:"speedModes"`
}

type runnerReceipt struct {
	RequestID string `json:"requestId"`
	State     string `json:"state"`
}

// Каталог относится только к Provider. При просмотре другого исполнителя
// Selection и Actual по-прежнему описывают сохранённый и работающий запуски.
type RunnerOptions struct {
	Schema          int              `json:"schema"`
	Identity        runnerIdentity   `json:"identity"`
	Revision        *int64           `json:"revision"`
	CatalogRevision string           `json:"catalogRevision"`
	Selection       runnerSelection  `json:"selection"`
	Effective       runnerParameters `json:"effective"`
	Inherited       runnerParameters `json:"inherited"`
	Sources         runnerParameters `json:"sources"`
	Models          []runnerModel    `json:"models"`
	Actual          *runnerActual    `json:"actual"`
	Receipt         *runnerReceipt   `json:"receipt"`
	Provider        string           `json:"provider"`
	WithSpeed       bool             `json:"withSpeed"`
	NextID          string           `json:"nextId"`
}

func (q Query) runnerIdentity() runnerIdentity {
	return runnerIdentity{
		Task:    q.Task,
		Profile: q.Profile,
		Attempt: q.Attempt,
		Node:    q.Target,
		Stage:   q.Key,
	}
}

func (run runnerEpoch) valid() bool {
	return operationPattern.MatchString(run.ID) && run.Epoch > 0 && positiveOrZero(run.Epoch)
}

func runnerSpeed(value string) bool {
	return value == "standard" || value == "fast" || value == "ultrafast"
}

func (params runnerParameters) valid() bool {
	return providerPattern.MatchString(params.Primary) && (params.Speed == "" || runnerSpeed(params.Speed)) &&
		(params.SpeedIssue == "" || params.SpeedIssue == "invalid_profile")
}

// Поддержку скорости подтверждает сам каталог или источник настройки.
// Повторяющиеся модели и неизвестные режимы не становятся пунктами меню.
func (view *RunnerOptions) validateModels() bool {
	view.WithSpeed = view.Sources.Speed != ""
	seen := map[string]bool{}
	for _, entry := range view.Models {
		if entry.ID == "" || seen[entry.ID] || entry.Efforts == nil {
			return false
		}
		seen[entry.ID] = true
		for i, mode := range entry.SpeedModes {
			if !runnerSpeed(mode) || slices.Contains(entry.SpeedModes[:i], mode) {
				return false
			}
			if mode == "standard" {
				view.WithSpeed = true
			}
		}
	}
	return true
}

// Посторонний каталог не должен открывать поля формы. Старый движок
// без согласованных режимов по-прежнему позволяет менять модель и усилие.
func (q Query) decodeOptions(raw []byte, provider string) (*RunnerOptions, string) {
	var view RunnerOptions
	if json.Unmarshal(raw, &view) != nil || view.Schema != 1 || view.Revision == nil ||
		!positiveOrZero(*view.Revision) || view.Models == nil || !view.Selection.valid() ||
		!view.Effective.valid() || view.Sources.Primary == "" || !view.validateModels() {
		return nil, "invalid"
	}
	if view.Identity != q.runnerIdentity() {
		return nil, "expired"
	}
	if view.Inherited.Primary == "" {
		view.Inherited = view.Effective
	}
	if !view.Inherited.valid() || view.Actual != nil && (!view.Actual.Run.valid() ||
		view.Actual.Speed != "" && !runnerSpeed(view.Actual.Speed)) {
		return nil, "invalid"
	}

	if provider == "" {
		provider = view.Selection.ParametersFor
	}
	view.Provider = provider
	view.NextID = api.OperationID()
	return &view, ""
}

// Не переносим текст диагностики CLI в интерфейс. Машинные причины
// различают смену снимка, недоступный каталог и несовместимую пару.
func runnerFailure(problem transport.Problem, failure string) string {
	switch {
	case problem.Error == "settings_unavailable" || problem.StatusCode == 404:
		return "pipeRunnerUnavailable"
	case problem.Error == "identity_conflict":
		return "expired"
	case strings.Contains(problem.Message, "speed_unavailable"):
		return "pipeRunnerBadSpeed"
	case strings.Contains(problem.Message, "effort_unavailable"):
		return "pipeRunnerBadEffort"
	case strings.Contains(problem.Message, "model_unavailable"):
		return "pipeRunnerBadModel"
	case problem.StatusCode == 409:
		return "pipeRunnerChanged"
	case problem.StatusCode == 503:
		return "pipeRunnerNoCatalog"
	}
	return failure
}

// Редактор может получить список исполнителей вместе с первым каталогом.
// Для явного выбора и сверки квитанции сохраняем прежний формат ответа.
func (c connection) fetchOptions(provider, accept string) ([]byte, string) {
	args := url.Values{
		"profile": {c.Profile},
		"attempt": {c.Attempt},
		"node":    {c.Target},
		"stage":   {c.Key},
	}
	if provider != "" {
		args.Set("provider", provider)
	}
	var problem transport.Problem
	path := c.path() + "/runner/options?" + args.Encode()
	raw, failure := transport.Exchange(c.ctx, c.port, "GET", path, nil, transport.Options{
		Accept:  accept,
		Problem: &problem,
	})
	if failure != "" {
		return nil, runnerFailure(problem, failure)
	}
	return raw, ""
}

func (c connection) optionsFor(provider string) (*RunnerOptions, string) {
	raw, failure := c.fetchOptions(provider, runnerAccept)
	if failure != "" {
		return nil, failure
	}
	return c.decodeOptions(raw, provider)
}

func (q Query) runnerTarget() bool {
	return len(q.Target) <= 41 && symbolPattern.MatchString(q.Target) && keyPattern.MatchString(q.Key)
}

// При неизвестном результате повторное открытие сверяет квитанцию
// по тем же правилам, что и ответ записи. Второй POST отсюда невозможен.
func (c connection) runnerSettings() Page {
	if !c.addressable() || !c.runnerTarget() || !digestPattern.MatchString(c.Revision) ||
		c.Provider != "" && !providerPattern.MatchString(c.Provider) ||
		c.Change != nil && !c.Change.valid() {
		return Page{Error: "invalid"}
	}

	page := c.readRunner()
	if c.Change == nil || page.Settings == nil {
		return page
	}

	reply := c.runnerResult(page.Settings)
	if reply.Retry != nil && *page.Settings.Revision != *c.Change.ExpectedRevision {
		page.Error = "pipeRunnerChanged"
		return page
	}
	if reply.Error != "" {
		page.Error = reply.Error
	}
	page.Retry = reply.Retry
	page.Notice = reply.Notice
	return page
}

// Прежний сервер игнорирует новый Accept и отдаёт настройки без обёртки.
// Только для него читаем список отдельно и подтверждаем каталог явно.
func (c connection) openEditor() (Page, bool) {
	raw, failure := c.fetchOptions("", runnerEditorAccept)
	if failure != "" {
		return Page{Error: failure}, false
	}
	var data struct {
		Settings json.RawMessage
		Runners  []string
	}
	if json.Unmarshal(raw, &data) != nil {
		return Page{Error: "invalid"}, false
	}
	combined := data.Settings != nil
	if combined {
		if data.Runners == nil {
			return Page{Error: "invalid"}, false
		}
		raw = data.Settings
	}

	saved, failure := c.decodeOptions(raw, "")
	if failure != "" {
		return Page{Error: failure}, false
	}
	page := Page{Settings: saved}
	if !combined {
		saved.Models = nil
		if failure = c.get("/api/factory/runners", &data); failure != "" {
			page.Error = failure
			return page, false
		}
	}
	for _, name := range data.Runners {
		if providerPattern.MatchString(name) && !slices.Contains(page.Runners, name) {
			page.Runners = append(page.Runners, name)
		}
	}
	return page, combined
}

// Сохранённый каталог уже относится к parametersFor. Для другого черновика
// читаем его собственные модели, при отказе оставляем список исполнителей.
func (c connection) readRunner() Page {
	page, combined := c.openEditor()
	if page.Error != "" {
		return page
	}
	saved := page.Settings
	provider := c.Provider
	if provider == "" {
		provider = saved.Selection.ParametersFor
	}
	if combined && provider == saved.Selection.ParametersFor && provider == saved.Effective.Primary {
		if !saved.editable() {
			page.Error = "pipeRunnerNoCatalog"
		}
		return page
	}

	saved.Models = nil
	options, failure := c.optionsFor(provider)
	if failure != "" {
		page.Error = failure
		return page
	}
	if c.Provider == "" && provider != options.Selection.ParametersFor {
		return Page{Error: "pipeRunnerChanged"}
	}
	page.Settings = options
	if !options.editable() {
		page.Error = "pipeRunnerNoCatalog"
	}
	return page
}

func (view RunnerOptions) editable() bool {
	return len(view.Models) > 0 && validText(view.CatalogRevision, 256)
}
