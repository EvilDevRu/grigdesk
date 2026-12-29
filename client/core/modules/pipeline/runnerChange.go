package pipeline

import (
	"encoding/json"
	"errors"
	"reflect"
	"strings"

	"grigdesk.local/tools/client/core/platform/transport"
)

// Одна правка несёт полный выбор и ожидания показанного каталога.
// Повтор после обрыва использует тот же запрос, включая его идентификатор.
type RunnerChange struct {
	Mode             string          `json:"mode"`
	RequestID        string          `json:"requestId"`
	ExpectedRevision *int64          `json:"expectedRevision"`
	ExpectedRun      *runnerEpoch    `json:"expectedRun"`
	CatalogRevision  string          `json:"catalogRevision"`
	Selection        runnerSelection `json:"selection"`
	WithSpeed        bool            `json:"withSpeed"`
}

// Отсутствие модели или усилия в неполном ответе не равносильно
// явному сбросу. Поле скорости необязательно для прежних движков.
func (s *runnerSelection) UnmarshalJSON(data []byte) error {
	var keys map[string]json.RawMessage
	if json.Unmarshal(data, &keys) != nil || keys["primary"] == nil ||
		keys["model"] == nil || keys["effort"] == nil {
		return errors.New("неполные параметры исполнителя")
	}

	type fields runnerSelection
	return json.Unmarshal(data, (*fields)(s))
}

// Значение модели непрозрачно и иногда содержит JSON. Усилие может
// быть явно пустым, а скорость ограничена общим контрактом сервера.
func (s runnerSelection) valid() bool {
	if !providerPattern.MatchString(s.ParametersFor) || s.Primary != nil && *s.Primary != s.ParametersFor {
		return false
	}
	for _, field := range []*string{s.Model, s.Effort} {
		if field != nil && *field != "" && (!validText(*field, 2048) || strings.ContainsAny(*field, "\n\r\t")) {
			return false
		}
	}
	return s.Speed == nil || runnerSpeed(*s.Speed)
}

// Пустая ревизия каталога допустима только при смене исполнителя.
// В этом случае все его параметры наследуются до первого чтения моделей.
func (change *RunnerChange) valid() bool {
	if change == nil || change.ExpectedRevision == nil || !positiveOrZero(*change.ExpectedRevision) ||
		!operationPattern.MatchString(change.RequestID) || !change.Selection.valid() ||
		change.ExpectedRun != nil && !change.ExpectedRun.valid() ||
		change.Selection.Speed != nil && !change.WithSpeed {
		return false
	}
	if change.CatalogRevision == "" {
		s := change.Selection
		return change.Mode == "next" && s.Model == nil && s.Effort == nil && s.Speed == nil
	}
	return validText(change.CatalogRevision, 256) && (change.Mode == "next" ||
		change.Mode == "restart" && change.ExpectedRun != nil)
}

// При старом закреплении поле speed обязано отсутствовать. При новом
// явный null снимает локальное ускорение, сохраняя остальные поля.
func (change RunnerChange) body(identity runnerIdentity) ([]byte, error) {
	s := change.Selection
	selection := payload{
		"primary":       s.Primary,
		"parametersFor": s.ParametersFor,
		"model":         s.Model,
		"effort":        s.Effort,
	}
	if change.WithSpeed {
		selection["speed"] = s.Speed
	}
	return json.Marshal(payload{
		"identity":         identity,
		"requestId":        change.RequestID,
		"mode":             change.Mode,
		"expectedRun":      change.ExpectedRun,
		"expectedRevision": change.ExpectedRevision,
		"catalogRevision":  change.CatalogRevision,
		"selection":        selection,
	})
}

func (view RunnerOptions) matches(change *RunnerChange) bool {
	return *view.Revision == *change.ExpectedRevision && (view.Actual == nil && change.ExpectedRun == nil ||
		view.Actual != nil && change.ExpectedRun != nil && view.Actual.Run == *change.ExpectedRun)
}

// Запрос выбора остаётся у исходного окна на время чтения каталога.
// Смена состояния или запуска не переносит согласие человека на новую эпоху.
func (c connection) prepareProvider() Page {
	change := c.Change
	provider := change.Selection.ParametersFor
	view, failure := c.optionsFor(provider)
	if failure != "" {
		return Page{Error: failure}
	}
	if !view.matches(change) || change.Selection.Primary == nil && view.Inherited.Primary != provider {
		return Page{Error: "pipeRunnerChanged"}
	}
	if !view.editable() {
		return Page{
			Settings: view,
			Error:    "pipeRunnerNoCatalog",
		}
	}
	change.CatalogRevision = view.CatalogRevision
	change.WithSpeed = view.WithSpeed
	return Page{Settings: view}
}

// Текущую попытку и привязку ключа к агенту проверяем перед записью.
// Версии выбора, каталога и процесса проверяет фабрика под блокировкой.
func (c connection) saveRunner(card *Card) Page {
	node := card.find(c.Target)
	if node == nil || node.Stage != c.Key ||
		c.Change.Mode == "restart" && (!card.Live || node.Status != "run") {
		return Page{Error: "expired"}
	}

	var catalog Page
	if c.Change.CatalogRevision == "" {
		c.Change = new(*c.Change)
		catalog = c.prepareProvider()
		if catalog.Error != "" {
			return catalog
		}
	}

	raw, err := c.Change.body(c.runnerIdentity())
	if err != nil {
		return Page{Error: "invalid"}
	}
	var problem transport.Problem
	opts := transport.Options{
		Accept:  runnerAccept,
		MIME:    "application/json",
		Problem: &problem,
	}
	reply, failure := transport.Exchange(c.ctx, c.port, "POST", c.path()+"/runner/settings", raw, opts)
	if failure == "" {
		view, _ := c.decodeOptions(reply, c.Change.Selection.ParametersFor)
		return c.runnerResult(view)
	}
	if problem.StatusCode == 0 && failure != "access" || problem.StatusCode >= 500 && problem.Error == "" {
		// Только чтение. Оборванный POST мог уже перезапустить процесс.
		view, _ := c.optionsFor("")
		return c.runnerResult(view)
	}
	catalog.Error = runnerFailure(problem, failure)
	return catalog
}

// Простого успешного HTTP-статуса недостаточно. Перезапуск принят
// отдельно от сохранения и может завершиться отказом новой эпохи.
func (q Query) runnerResult(view *RunnerOptions) Page {
	unknown := Page{
		Error: "pipeRunnerUnknown",
		Retry: q.Change,
	}
	if view == nil || view.Receipt == nil || view.Receipt.RequestID != q.Change.RequestID ||
		*view.Revision <= *q.Change.ExpectedRevision || !reflect.DeepEqual(view.Selection, q.Change.Selection) {
		return unknown
	}
	if q.Change.Mode == "next" && view.Receipt.State == "saved" {
		return Page{
			Settings: view,
			Notice:   "pipeRunnerSaved",
		}
	}
	if q.Change.Mode == "restart" {
		switch view.Receipt.State {
		case "pending", "consumed", "started":
			return Page{
				Settings: view,
				Notice:   "pipeRunnerRestarting",
			}
		case "failed", "stale":
			return Page{
				Settings: view,
				Error:    "pipeRunnerRestartFailed",
			}
		}
	}
	return unknown
}
