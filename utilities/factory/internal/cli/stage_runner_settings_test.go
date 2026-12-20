package cli

import (
	"errors"
	"testing"

	"grigdesk.local/tools/utilities/factory/internal/runner"
	"grigdesk.local/tools/utilities/factory/internal/state"
)

// codexSolCatalog повторяет форму каталога Codex: алиасов у исполнителя нет, записи
// различаются версией и семейством. Семейство профиля обязано разворачиваться в точный id.
func codexSolCatalog() []runner.StageModel {
	return []runner.StageModel{
		{ID: "gpt-9.1-sol", Efforts: []string{"high", "max"}},
		{ID: "gpt-9.1-other", Efforts: []string{"high"}},
		{ID: "gpt-9.2-other", Efforts: []string{"high"}},
	}
}

// familySettingsCLI собирает сервис редактора с профильной политикой по умолчанию.
// Catalog в view не порождает процессов: resolution читает уже снятые записи моделей.
func familySettingsCLI(config map[string]string) stageSettingsCLI {
	return stageSettingsCLI{request: runner.DispatchRequest{
		Stage: "BUILD", Config: config,
	}}
}

// TestViewResolvesProfileFamily проверяет согласование редактора с Dispatch:
// FAMILY профиля без EXACT показывается разрешённым id каталога, а не именем семейства.
// Прежде карточка узла показывала «sol», запуск шёл на gpt-9.1-sol, и «Сохранить»
// с изменённым только effort отвечало 409 model_unavailable.
func TestViewResolvesProfileFamily(t *testing.T) {
	cases := map[string]struct {
		config        map[string]string
		wantInherited string
		wantEffective string
	}{
		"family без EXACT": {
			config:        map[string]string{"PROJECT_RUNNER_PRIMARY": "codex", "MODEL_DEFAULT_CODEX_FAMILY": "sol"},
			wantInherited: "gpt-9.1-sol",
			wantEffective: "gpt-9.1-sol",
		},
		"family с версией": {
			config: map[string]string{
				"PROJECT_RUNNER_PRIMARY":      "codex",
				"MODEL_DEFAULT_CODEX_FAMILY":  "other",
				"MODEL_DEFAULT_CODEX_VERSION": "9.1",
			},
			wantInherited: "gpt-9.1-other",
			wantEffective: "gpt-9.1-other",
		},
		"EXACT не трогается даже без каталога": {
			config: map[string]string{
				"PROJECT_RUNNER_PRIMARY":    "codex",
				"MODEL_DEFAULT_CODEX_EXACT": "gpt-9.0-retired",
			},
			wantInherited: "gpt-9.0-retired",
			wantEffective: "gpt-9.0-retired",
		},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			service := familySettingsCLI(tc.config)
			view := service.view(state.StageRunnerSettings{}, "codex", codexSolCatalog())

			if view.Inherited.Model != tc.wantInherited {
				t.Fatalf("inherited: ожидали %q, получили %q", tc.wantInherited, view.Inherited.Model)
			}
			if view.Effective.Model != tc.wantEffective {
				t.Fatalf("effective: ожидали %q, получили %q", tc.wantEffective, view.Effective.Model)
			}
		})
	}
}

// TestViewKeepsFamilyWithoutCatalog оставляет профильное значение, когда metadata
// недоступна: show обязан отвечать и без каталога, подменять имя семейства нельзя.
func TestViewKeepsFamilyWithoutCatalog(t *testing.T) {
	service := familySettingsCLI(map[string]string{
		"PROJECT_RUNNER_PRIMARY":     "codex",
		"MODEL_DEFAULT_CODEX_FAMILY": "sol",
	})
	view := service.view(state.StageRunnerSettings{}, "codex", nil)

	if view.Effective.Model != "sol" {
		t.Fatalf("без каталога ожидали профильное семейство, получили %q", view.Effective.Model)
	}
}

// Старый выбор этапа читается как текущий Flash без перезаписи исходной записи.
// Унаследованная модель и проверка усилия согласованы с запуском через Go.
func TestStageSettingsDeepSeekFlash(t *testing.T) {
	service := familySettingsCLI(map[string]string{"PROJECT_RUNNER_PRIMARY": "deepseek"})
	old := `["deepseek-official","deepseek-v4-flash-vision-exp"]`
	flash := `["deepseek-official","deepseek-flash"]`
	models := []runner.StageModel{{ID: flash, Efforts: []string{"high"}, Aliases: []string{old}}}
	saved := state.StageRunnerSettings{
		Selection: state.StageRunnerSelection{ParametersFor: "deepseek", Model: &old},
	}
	view := service.view(saved, "deepseek", models)
	if view.Inherited.Model != flash || view.Effective.Model != flash || *view.Selection.Model != flash {
		t.Fatalf("выбор Flash не согласован с запуском: %+v", view)
	}
	if *saved.Selection.Model == flash {
		t.Fatal("чтение изменило сохранённую модель")
	}
	effort := "high"
	saved.Selection.Effort = &effort
	got, _, _, err := validateStageSettingsPair(saved.Selection, view, "")
	if err != nil || got != flash {
		t.Fatalf("проверка старого выбора вернула %q: %v", got, err)
	}
}

// TestStageSettingsQwenDefault разрешает менять усилие у модели по умолчанию.
// Наследуемый id берётся из того же порядка моделей, что использует wrapper.
func TestStageSettingsQwenDefault(t *testing.T) {
	service := familySettingsCLI(map[string]string{"PROJECT_RUNNER_PRIMARY": "qwen"})
	models := []runner.StageModel{
		{ID: "qwen3.8-max(openai)", Efforts: []string{"", "none", "low", "medium", "xhigh"}},
		{ID: "qwen4-max(openai)", Efforts: []string{"", "none", "low", "high", "xhigh"}},
	}
	view := service.view(state.StageRunnerSettings{}, "qwen", models)
	effort := "medium"
	model, got, _, err := validateStageSettingsPair(
		state.StageRunnerSelection{ParametersFor: "qwen", Effort: &effort}, view, "",
	)
	if err != nil || model != models[0].ID || got != effort {
		t.Fatalf("ожидали наследуемую модель с усилием %q, получили (%q, %q): %v", effort, model, got, err)
	}
}

// TestValidateStageSettingsPairFamily закрывает apply с профильным FAMILY: выбор только
// effort проходит против разрешённого id, а неизвестное семейство отвергается как раньше.
func TestValidateStageSettingsPairFamily(t *testing.T) {
	service := familySettingsCLI(map[string]string{
		"PROJECT_RUNNER_PRIMARY":     "codex",
		"MODEL_DEFAULT_CODEX_FAMILY": "sol",
	})
	view := service.view(state.StageRunnerSettings{}, "codex", codexSolCatalog())
	effort := "max"

	model, got, _, err := validateStageSettingsPair(
		state.StageRunnerSelection{ParametersFor: "codex", Effort: &effort}, view, "",
	)
	if err != nil {
		t.Fatalf("apply с FAMILY и effort без EXACT обязан проходить: %v", err)
	}
	if model != "gpt-9.1-sol" || got != "max" {
		t.Fatalf("ожидали пару (gpt-9.1-sol, max), получили (%q, %q)", model, got)
	}

	family := "sol"

	model, _, _, err = validateStageSettingsPair(
		state.StageRunnerSelection{ParametersFor: "codex", Model: &family, Effort: &effort}, view, "",
	)
	if err != nil || model != "gpt-9.1-sol" {
		t.Fatalf("семейство в выборе узла обязано развернуться: %q (%v)", model, err)
	}

	missing := "luna"

	if _, _, _, err := validateStageSettingsPair(
		state.StageRunnerSelection{ParametersFor: "codex", Model: &missing}, view, "",
	); !errors.Is(err, state.ErrConflict) {
		t.Fatalf("неизвестное семейство обязано дать конфликт, получили %v", err)
	}
}
