package projects

import (
	"context"
	"reflect"
	"regexp"
	"slices"
	"strings"
)

type edit struct {
	ID   string
	From map[string]*string
	To   map[string]string
}

var modelValue = regexp.MustCompile("^[-A-Za-z0-9._,:/@=+]{0,512}$")

// Имена и возможности полей берём из текущей конфигурации сервера.
// Ограничения совпадают с profileConfig.ts, произвольных команд здесь нет.
func (f field) accepts(value string) bool {
	switch f.Name {
	case "primary":
		return providerID.MatchString(value)
	case "failover":
		if value == "" {
			return true
		}
		for _, id := range strings.Split(value, ",") {
			if !providerID.MatchString(id) {
				return false
			}
		}
		return len(value) <= 1024
	case "speed":
		return value == "" || slices.Contains(f.Modes, value)
	case "value":
		return length(value) <= 2000 && !strings.ContainsAny(value, "\"'\\$\x60;") &&
			!strings.ContainsFunc(value, func(r rune) bool {
				return r < 32 || r == 127
			})
	}

	return modelValue.MatchString(value)
}

// Сравнение охватывает и нетронутые поля группы: сервер получает их вместе
// с правкой. Несовпадение блокирует запись до явного обновления формы.
func (e edit) resolve(rows []group) (group, string) {
	for _, g := range rows {
		if g.ID != e.ID || !g.Editable {
			continue
		}
		if len(e.From) != len(g.Fields) {
			break
		}

		found := 0

		for _, f := range g.Fields {
			if before, ok := e.From[f.Key]; !ok || !reflect.DeepEqual(before, f.Value) {
				return group{}, "projectProfileConflict"
			}
			if value, ok := e.To[f.Key]; ok {
				if !f.accepts(value) {
					return group{}, "projectValue"
				}
				found++
			}
		}

		if found == 0 || found != len(e.To) {
			return group{}, "invalid"
		}

		return g, ""
	}

	return group{}, "projectProfileConflict"
}

// За одно подтверждение отправляем одну пару исполнителей, одну модель
// или одну переменную. Скорость не сбрасываем при смене семейства модели.
func (e edit) operation(g group) object {
	op := object{"kind": g.Kind}

	if g.Role != "" {
		op["role"] = g.Role
	}
	if g.Provider != "" {
		op["provider"] = g.Provider
	}
	for _, f := range g.Fields {
		if value, ok := e.To[f.Key]; ok {
			op[f.Name] = value
		} else if f.Name != "speed" && f.Value != nil {
			op[f.Name] = *f.Value
		}
	}

	return object{"operations": []object{op}}
}

// После PATCH заменяем только изменённый источник из ответа сервера.
// Потерянная квитанция не должна приводить к автоматической повторной записи.
func (c *config) patch(ctx context.Context, port int, base string, g group, e edit) string {
	if g.Kind == "variable" {
		var result struct {
			Profile, File string
			Variables     []variable
		}
		item := g.Fields[0]
		change := object{
			"name": item.Key,
			"from": item.Value,
			"to":   e.To[item.Key],
		}
		input := object{
			"file":    g.File,
			"changes": []object{change},
		}

		if failure := exchange(ctx, port, "PATCH", base+"variables", input, &result); failure != "" {
			return failure
		}
		if result.Profile != c.Profile || result.File != g.File || result.Variables == nil {
			return "projectUnconfirmed"
		}
		if g.File == "profile.sh" {
			c.Variables.ProfileSh = result.Variables
		} else {
			c.Variables.Dashboard = result.Variables
		}

		return ""
	}

	var result config

	if failure := exchange(ctx, port, "PATCH", base+"runners", e.operation(g), &result); failure != "" {
		return failure
	}
	if result.Profile != c.Profile || result.Runners == nil {
		return "projectUnconfirmed"
	}

	c.Runners = result.Runners

	return ""
}

// Перед подтверждённой записью ещё раз читаем профиль. Переменные также
// проверяются по from под блокировкой сервера, у runners такой ревизии нет.
func configure(ctx context.Context, port int, q Query) Reply {
	base := "/api/profiles/" + q.Project + "/"
	var data config

	if failure := exchange(ctx, port, "GET", base+"config", nil, &data); failure != "" {
		return Reply{Error: failure}
	}
	if data.Profile != q.Project || data.Variables.ProfileSh == nil || data.Variables.Dashboard == nil ||
		data.Runners == nil {
		return Reply{Error: "invalid"}
	}

	groups := data.groups()

	if q.Kind == "config" {
		return Reply{Data: groups}
	}

	g, failure := q.Edit.resolve(groups)

	if failure != "" {
		return Reply{Error: failure}
	}
	if failure = data.patch(ctx, port, base, g, *q.Edit); failure != "" {
		return Reply{Error: failure}
	}

	return Reply{Data: data.groups()}
}
