package projects

import (
	"encoding/json"
	"reflect"
	"slices"
	"strings"
	"testing"

	"grigdesk.local/tools/client/core/catalog"
)

// Различаем отсутствие коллекции от намеренного удаления последней папки.
// Проверяем команды до отправки, включая идентификаторы старых профилей.
func TestQuery(t *testing.T) {
	valid := passport{
		Title:       "Demo",
		Description: ptr(""),
		Tags:        []string{},
		Repos:       []ref{},
	}
	tests := []Query{
		{
			Kind:    "detail",
			Project: "1_old",
		},
		{
			Kind:     "create",
			Project:  "demo",
			Passport: &valid,
		},
		{
			Kind:     "save",
			Project:  "demo",
			Revision: ptr(0),
			Passport: &valid,
		},
		{
			Kind:  "check",
			Repos: []ref{{Dir: "/a b"}},
		},
	}

	for _, q := range tests {
		if !q.valid() {
			t.Errorf("Отклонена команда %s", q.Kind)
		}
	}

	invalid := []Query{
		{
			Kind:    "detail",
			Project: "../profiles",
		},
		{
			Kind:    "detail",
			Project: "demo?scope=all",
		},
		{
			Kind:     "create",
			Project:  "1_old",
			Passport: &valid,
		},
		{
			Kind:     "create",
			Project:  "demo",
			Passport: &valid,
			Revision: ptr(0),
		},
		{
			Kind:     "save",
			Project:  "demo",
			Passport: &valid,
		},
		{
			Kind:     "save",
			Project:  "demo",
			Passport: &valid,
			Revision: ptr(-1),
		},
		{
			Kind:    "status",
			Project: "demo",
			Repos:   []ref{{"same", "/a"}, {"same", "/b"}},
		},
		{
			Kind:  "check",
			Repos: []ref{{Dir: "relative"}},
		},
		{
			Kind:  "check",
			Repos: []ref{{Dir: "/a\x00"}},
		},
		{
			Kind:     "delete",
			Project:  "demo",
			Revision: ptr(1),
		},
		{
			Kind:      "archive",
			Project:   "demo",
			Confirmed: true,
		},
		{
			Kind:    "configure",
			Project: "demo",
			Edit:    &edit{},
		},
	}

	for _, q := range invalid {
		if q.valid() {
			t.Errorf("Пропущена неверная команда %s", q.Kind)
		}
	}
}

// Иконка в запросе имеет три состояния, а ограничения размеров текста
// считаются в кодовых единицах UTF-16, как в общих контрактах сервера.
func TestInput(t *testing.T) {
	valid := passport{
		Title:       "Atlas",
		Description: ptr(""),
		Tags:        []string{},
		Repos:       []ref{},
	}
	changes := []func(*passport){
		func(p *passport) {
			p.Icon = json.RawMessage(`"file:///tmp/icon.png"`)
		},
		func(p *passport) {
			p.Icon = json.RawMessage(`"data:image/png;base64,abc"`)
		},
		func(p *passport) {
			p.Title = strings.Repeat("😀", 61)
		},
		func(p *passport) {
			p.Tags = nil
		},
		func(p *passport) {
			p.Repos = nil
		},
		func(p *passport) {
			p.Description = nil
		},
		func(p *passport) {
			p.DefaultRepoKey = ptr("missing")
		},
		func(p *passport) {
			p.Tags = []string{strings.Repeat("я", 33)}
		},
	}

	for i, change := range changes {
		p := valid
		change(&p)

		if p.valid() {
			t.Errorf("Не обнаружена потеря поля, вариант %d", i)
		}
	}

	valid.Icon = json.RawMessage("null")

	if !valid.valid() {
		t.Error("Нельзя явно убрать иконку")
	}
}

// Проверяем защиту от коллизий имён провайдеров и ролей. Произвольные
// переменные из runners.env можно лишь видеть, запись не должна их угадывать.
func TestModelGroups(t *testing.T) {
	c := config{Runners: map[string]string{
		"PROJECT_RUNNER_PRIMARY":                   "codex",
		"PROJECT_RUNNER_FAILOVER":                  "claude,other-ai,other_ai,x_codex",
		"MODEL_TEST_OTHER_AI_FAMILY":               "existing",
		"MODEL_X_X_CODEX_EXACT":                    "existing",
		"MODEL_CODE_REVIEW_CLAUDE_FAMILY_FAILOVER": "backup",
		"STAGE_CODE_REVIEW_PRIMARY":                "claude",
		"STAGE_CODE_REVIEW_FAILOVER":               "codex",
	}}
	groups := c.groups()

	for _, key := range []string{"MODEL_TEST_OTHER_AI_FAMILY", "MODEL_X_X_CODEX_EXACT"} {
		index := slices.IndexFunc(groups, func(g group) bool {
			return g.ID == "raw/"+key
		})

		if index == -1 || groups[index].Editable {
			t.Fatalf("Коллизия %s не защищена", key)
		}
	}

	const (
		backup = "MODEL_CODE_REVIEW_CLAUDE_FAMILY_FAILOVER"
		speed  = "MODEL_CODE_REVIEW_CLAUDE_SPEED"
	)
	e := edit{
		ID: "model/CODE_REVIEW/claude",
		From: map[string]*string{
			backup: ptr("backup"),
			speed:  nil,
		},
		To: map[string]string{speed: "fast"},
	}
	g, failure := e.resolve(groups)

	if failure != "" {
		t.Fatal(failure)
	}

	expected := object{"operations": []object{{
		"kind":           "model",
		"role":           "CODE_REVIEW",
		"provider":       "claude",
		"speed":          "fast",
		"familyFailover": "backup",
	}}}

	if got := e.operation(g); !reflect.DeepEqual(got, expected) {
		t.Error(got)
	}

	e.To[speed] = "ultrafast"

	if _, failure := e.resolve(groups); failure != "projectValue" {
		t.Error("Недопустимый режим скорости", failure)
	}

	e.To = map[string]string{backup: "different"}

	if _, ok := e.operation(g)["operations"].([]object)[0]["speed"]; ok {
		t.Error("Унаследованная скорость не должна записываться")
	}

	c.Runners[speed] = "standard"

	if _, failure := e.resolve(c.groups()); failure != "projectProfileConflict" {
		t.Error("Стороннее изменение проигнорировано", failure)
	}
}

// В автономном проекте имитируем правку второй сессией. Даже при ревизии 0
// неверный префикс фабрики и повторное сохранение должны быть отклонены.
func TestDemoRevision(t *testing.T) {
	defer catalog.ReplaceSampleProjects(catalog.Sample().Projects)
	handle := New(nil)
	ctx := t.Context()
	current := handle(ctx, 0, Query{
		Kind:    "detail",
		Project: "atlas",
	}).Data.(project)
	p := passport{
		Title:       "New",
		Description: ptr(""),
		Tags:        []string{},
		Repos:       []ref{},
	}
	q := Query{
		Kind:     "save",
		Project:  current.ID,
		Revision: current.Revision,
		Passport: &p,
	}

	if got := handle(ctx, 0, q); got.Error != "projectFixed" {
		t.Fatal(got)
	}

	p.Repos = slices.Clone(current.Profile.Repos)

	if got := handle(ctx, 0, q); got.Error != "" || *got.Data.(project).Revision != 1 {
		t.Fatal(got)
	}
	if got := handle(ctx, 0, q); got.Error != "projectConflict" {
		t.Fatal(got)
	}
}
