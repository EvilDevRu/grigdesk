package projects

import (
	"maps"
	"regexp"
	"slices"
	"strings"
)

type variable struct {
	Name     string
	Value    *string
	Editable bool
	Reason   string
}

type config struct {
	Profile   string
	Variables struct {
		ProfileSh []variable
		Dashboard []variable
	}
	Runners map[string]string
}

type field struct {
	Key   string   `json:"key"`
	Name  string   `json:"name"`
	Value *string  `json:"value"`
	Modes []string `json:"modes,omitempty"`
}

type group struct {
	ID       string  `json:"id"`
	Kind     string  `json:"kind"`
	Role     string  `json:"role,omitempty"`
	Provider string  `json:"provider,omitempty"`
	File     string  `json:"file,omitempty"`
	Editable bool    `json:"editable"`
	Missing  bool    `json:"missing,omitempty"`
	Fields   []field `json:"fields"`
}

var (
	providerID = regexp.MustCompile("^[a-z][a-z0-9_-]{0,63}$")
	roleID     = regexp.MustCompile("^[A-Z][A-Z0-9_]{0,63}$")
	runnerKey  = regexp.MustCompile("^(PROJECT_RUNNER|STAGE_([A-Z][A-Z0-9_]{0,63}))_(PRIMARY|FAILOVER)$")
	fields     = map[string]string{
		"FAMILY":          "family",
		"FAMILY_FAILOVER": "familyFailover",
		"VERSION":         "version",
		"VARIANT":         "variant",
		"EFFORT":          "effort",
		"SPEED":           "speed",
		"EXACT":           "exact",
	}
	modes = map[string][]string{
		"codex":  {"standard", "fast", "ultrafast"},
		"claude": {"standard", "fast"},
	}
)

func providerKey(name string) string {
	return strings.ToUpper(strings.ReplaceAll(name, "-", "_"))
}

// В роли и в имени исполнителя могут встречаться подчёркивания. Если
// разбиений больше одного, не угадываем адрес команды по первому совпадению.
func address(key string, providers map[string]bool) (role, provider, name string) {
	body, ok := strings.CutPrefix(key, "MODEL_")

	if !ok {
		return
	}
	for id := range providers {
		for suffix, field := range fields {
			candidate, ok := strings.CutSuffix(body, "_"+providerKey(id)+"_"+suffix)

			if !ok || !roleID.MatchString(candidate) {
				continue
			}
			if provider != "" {
				return "", "", ""
			}

			role, provider, name = candidate, id, field
		}
	}

	return
}

// Одна роль с исполнителем — одна модельная операция. Пустая скорость
// наследуется и не создаёт строку в профиле при изменении другого поля.
func model(groups map[string]*group, role, provider string) *group {
	id := "model/" + role + "/" + provider

	if groups[id] == nil {
		groups[id] = &group{
			ID:       id,
			Kind:     "model",
			Role:     role,
			Provider: provider,
			Editable: true,
		}
	}

	return groups[id]
}

// Незнакомые строки показываем отдельно, без кнопки записи. В пару
// исполнителей включаем резерв даже при отсутствии явного значения.
func (c config) runners(groups map[string]*group) map[string]bool {
	known := map[string]bool{
		"claude": true,
		"codex":  true,
	}

	for key, value := range c.Runners {
		match := runnerKey.FindStringSubmatch(key)

		if match == nil {
			continue
		}

		role := match[2]

		for _, id := range strings.Split(value, ",") {
			if providerID.MatchString(id) {
				known[id] = true

				if modes[id] != nil {
					stage := role

					if stage == "" {
						stage = "DEFAULT"
					}

					model(groups, stage, id)
				}
			}
		}

		if match[3] != "PRIMARY" || !providerID.MatchString(value) {
			continue
		}

		reserve := match[1] + "_FAILOVER"
		fallback := c.Runners[reserve]
		id := "runner/" + role
		groups[id] = &group{
			ID:       id,
			Kind:     "runner",
			Role:     role,
			Editable: true,
			Fields: []field{
				{
					Key:   key,
					Name:  "primary",
					Value: &value,
				}, {
					Key:   reserve,
					Name:  "failover",
					Value: &fallback,
				},
			},
		}
	}

	return known
}

// Сначала определяем всех исполнителей, затем разбираем модельные ключи.
// Для поддерживаемых ролей добавляем выбор скорости, даже если его ещё нет в файле.
func (c config) models(groups map[string]*group, known map[string]bool) {
	for _, key := range slices.Sorted(maps.Keys(c.Runners)) {
		role, provider, name := address(key, known)

		if provider == "" {
			continue
		}

		current := model(groups, role, provider)
		value := c.Runners[key]
		item := field{
			Key:   key,
			Name:  name,
			Value: &value,
		}

		if name == "speed" {
			item.Modes = modes[provider]
		}

		current.Fields = append(current.Fields, item)
	}

	for _, item := range groups {
		if item.Kind != "model" || modes[item.Provider] == nil {
			continue
		}

		key := "MODEL_" + item.Role + "_" + providerKey(item.Provider) + "_SPEED"
		role, id, _ := address(key, known)

		if _, found := c.Runners[key]; !found && id == item.Provider && role == item.Role {
			item.Fields = append(item.Fields, field{
				Key:   key,
				Name:  "speed",
				Modes: modes[id],
			})
		}
	}
}

// Отделяем редактируемые группы от служебных записей. Сортировка даёт
// стабильные идентификаторы для возврата к строке после обновления.
func (c config) groups() []group {
	groups := map[string]*group{}
	known := c.runners(groups)
	c.models(groups, known)
	result := []group{}
	used := map[string]bool{}

	for _, id := range slices.Sorted(maps.Keys(groups)) {
		g := groups[id]

		if len(g.Fields) > 0 {
			result = append(result, *g)
		}
		for _, item := range g.Fields {
			used[item.Key] = true
		}
	}

	for _, key := range slices.Sorted(maps.Keys(c.Runners)) {
		if !used[key] {
			value := c.Runners[key]
			result = append(result, group{
				ID:   "raw/" + key,
				Kind: "raw",
				Fields: []field{{
					Key:   key,
					Name:  "raw",
					Value: &value,
				}},
			})
		}
	}

	for _, source := range []struct {
		file string
		rows []variable
	}{
		{"profile.sh", c.Variables.ProfileSh}, {"dashboard.env", c.Variables.Dashboard},
	} {
		for _, item := range source.rows {
			result = append(result, group{
				ID:       source.file + "/" + item.Name,
				Kind:     "variable",
				File:     source.file,
				Editable: item.Editable,
				Missing:  item.Reason == "file_missing",
				Fields: []field{{
					Key:   item.Name,
					Name:  "value",
					Value: item.Value,
				}},
			})
		}
	}

	return result
}
