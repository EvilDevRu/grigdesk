package pipeline

import (
	"cmp"
	"slices"
	"strings"

	"grigdesk.local/tools/client/core/catalog"
	"grigdesk.local/tools/client/core/platform/api"
)

// Выбор на будущее меняет подпись ещё не начавшегося этапа.
// Начавшийся этап сохраняет параметры запуска до подтверждённого перезапуска.
func (job *practice) sampleRunner(node *Node) {
	var runner Runner
	if node.Runner != nil {
		runner = *node.Runner
	}
	if runner.Primary == "" {
		runner.Primary = runner.Actual
	}

	view, saved := job.Settings[node.ID]
	if saved {
		runner.Primary = view.Selection.ParametersFor
	}
	if node.Status == "pending" {
		policy := &modelPolicy{Exact: runner.Model}
		if saved {
			policy.Exact = view.Effective.Model
			policy.Speed = view.Effective.Speed
		}
		runner.Models = map[string]*modelPolicy{runner.Primary: policy}
		runner.Actual = ""
		runner.Model = ""
		runner.Speed = ""
		runner.Attempts = nil
	} else if actual := view.Actual; actual != nil {
		runner.Actual = actual.Provider
		runner.Model = actual.Model
		runner.Speed = actual.Speed
		if actual.Run.Epoch > 1 {
			runner.Attempts = append(slices.Clone(runner.Attempts), Run{
				ID:     actual.Run.ID,
				Epoch:  &actual.Run.Epoch,
				Runner: actual.Provider,
				Model:  actual.Model,
				Effort: &actual.Effort,
			})
		}
	}
	node.Runner = &runner
}

// Работающий процесс сохраняет исходные параметры, даже если в примере
// человек уже выбрал другую модель для следующего запуска.
func (job *practice) exampleView(q Query, node *Node) RunnerOptions {
	view := job.Settings[node.ID]
	if view.Revision == nil {
		view.Schema = 1
		view.Identity = q.runnerIdentity()
		view.Revision = new(int64)
		primary := node.Runner.Primary
		if primary == "" {
			primary = strings.ToLower(catalog.Sample().Models[0].Provider)
		}
		view.Inherited.Primary = primary
		view.Selection.ParametersFor = primary
	}

	if node.Status != "run" {
		view.Actual = nil
	} else if view.Actual == nil {
		effort := "medium"
		if runs := node.Runner.Attempts; len(runs) > 0 && runs[len(runs)-1].Effort != nil {
			effort = *runs[len(runs)-1].Effort
		}
		view.Actual = &runnerActual{
			Run: runnerEpoch{
				ID:    "demo",
				Epoch: 1,
			},
			Provider: node.Runner.Actual,
			Model:    node.Runner.Model,
			Effort:   effort,
			Speed:    cmp.Or(node.Runner.Speed, "standard"),
		}
	}
	return view
}

// Используем встроенные модели без обращения к установленным адаптерам.
// Перечень исполнителей общий, параметры относятся только к выбранному.
func (view *RunnerOptions) sampleModels(provider string) []string {
	view.Provider = provider
	view.NextID = api.OperationID()
	view.CatalogRevision = "sample-" + provider
	view.Models = nil

	var providers []string
	for _, model := range catalog.Sample().Models {
		id := strings.ToLower(model.Provider)
		if !slices.Contains(providers, id) {
			providers = append(providers, id)
		}
		if id == provider {
			view.Models = append(view.Models, runnerModel{
				ID:         model.ID,
				Label:      model.Name,
				Efforts:    model.Efforts,
				SpeedModes: model.Speeds,
			})
		}
	}
	return providers
}

// Независимые поля наследуют значения из примера профиля.
// Применяем их также при подтверждённом перезапуске.
func (view *RunnerOptions) sampleParameters() {
	view.WithSpeed = slices.Contains(view.Models[0].SpeedModes, "standard")
	view.Inherited.Model = view.Models[0].ID
	view.Inherited.Effort = "medium"
	view.Inherited.Speed = "standard"
	view.Effective = view.Inherited
	view.Effective.Primary = view.Selection.ParametersFor
	if value := view.Selection.Model; value != nil {
		view.Effective.Model = *value
	}
	if value := view.Selection.Effort; value != nil {
		view.Effective.Effort = *value
	}
	if value := view.Selection.Speed; value != nil {
		view.Effective.Speed = *value
	}
}

// Изменения хранятся в памяти демонстрационной попытки и не попадают
// в рабочий профиль. Перезапуск меняет эпоху одного выбранного этапа.
func (job *practice) runnerExample(q Query, card *Card) Page {
	node := card.find(q.Target)
	if card.Terminal != "" || node == nil || node.Kind != "agent" || node.Stage != q.Key {
		return Page{Error: "expired"}
	}

	view := job.exampleView(q, node)
	provider := q.Provider
	if q.Kind == "runnerSave" {
		if !q.Change.valid() || !view.matches(q.Change) {
			return Page{Error: "pipeRunnerChanged"}
		}
		view.Selection = q.Change.Selection
	}
	if provider == "" {
		provider = view.Selection.ParametersFor
	}
	providers := view.sampleModels(provider)
	if len(view.Models) == 0 {
		return Page{Error: "pipeRunnerNoCatalog"}
	}
	view.sampleParameters()
	if q.Kind != "runnerSave" {
		return Page{
			Settings: &view,
			Runners:  providers,
		}
	}

	view.Revision = new(*view.Revision + 1)
	view.Receipt = &runnerReceipt{
		RequestID: q.Change.RequestID,
		State:     "saved",
	}
	if q.Change.Mode == "restart" {
		view.Receipt.State = "started"
		view.Actual = &runnerActual{
			Run: runnerEpoch{
				ID:    "demo",
				Epoch: view.Actual.Run.Epoch + 1,
			},
			Provider: provider,
			Model:    view.Effective.Model,
			Effort:   view.Effective.Effort,
			Speed:    view.Effective.Speed,
		}
	}
	if job.Settings == nil {
		job.Settings = make(map[string]RunnerOptions)
	}
	job.Settings[node.ID] = view
	return q.runnerResult(&view)
}
