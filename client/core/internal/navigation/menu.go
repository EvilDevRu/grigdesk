// Package navigation собирает меню оболочки из доступных разделов.
// Правила размещения и резервирования имён общие для сервера и примера.
package navigation

import (
	"cmp"
	"regexp"
	"slices"
	"strings"
)

type Item struct {
	ID      string `json:"id"`
	Label   string `json:"label"`
	Group   string `json:"group"`
	About   string `json:"about"`
	Version string `json:"version"`
	System  bool   `json:"system"`
	order   int
}

type Placement struct {
	Path, Label, Group string
	Order              *int
}

type Plugin struct {
	ID, Name, Version, Description string
	Enabled, System                bool
	Nav                            *Placement
	Compatibility                  struct{ Status string }
}

var pluginID = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,40}$`)

// Значения по умолчанию сохраняют привычный порядок встроенных разделов.
// Терминал принадлежит оболочке, поэтому каталог не может отключить или заменить его.
var builtins = map[string]struct {
	group string
	order int
}{
	"inbox":    {"rail", 30},
	"video":    {"tools", 10},
	"telegram": {"tools", 20},
	"github":   {"tools", 30},
	"sound":    {"tools", 45},
	"showcase": {"tools", 50},
	"shelf":    {"dock", 20},
	"ssh":      {"dock", 40},
	"db":       {"dock", 50},
	"docker":   {"dock", 60},
}

// Menu возвращает только публичные свойства разделов в порядке отображения.
// Системные идентификаторы заняты даже при отключении встроенных плагинов.
func Menu(plugins []Plugin, sections []string) []Item {
	rows := []Item{{
		ID:     "terminal",
		System: true,
		Group:  "dock",
		order:  70,
	}}
	// Серверный плагин code предоставляет API встроенному редактору.
	// Его устаревший пункт дока не должен возвращаться с обновлением меню.
	reserved := append(slices.Clone(sections), "tools", "terminal", "code")
	for _, card := range plugins {
		nav := card.Nav
		id := card.ID
		if !card.Enabled || nav == nil || nav.Path == "" || !pluginID.MatchString(id) ||
			slices.Contains(reserved, id) || card.Compatibility.Status == "incompatible" {
			continue
		}
		builtin, known := builtins[id]
		if known && !card.System {
			continue
		}

		item := Item{
			ID:      id,
			Label:   cmp.Or(strings.TrimSpace(nav.Label), card.Name, id),
			Group:   nav.Group,
			About:   card.Description,
			Version: card.Version,
			System:  card.System,
			order:   1 << 30,
		}
		if item.Group == "" && known {
			item.Group, item.order = builtin.group, builtin.order
		}
		if item.Group != "tools" && item.Group != "dock" {
			item.Group = "rail"
		}
		if nav.Order != nil {
			item.order = *nav.Order
		}
		rows = append(rows, item)
		reserved = append(reserved, id)
	}

	slices.SortFunc(rows, func(a, b Item) int {
		return cmp.Or(cmp.Compare(a.order, b.order), strings.Compare(a.Label, b.Label), strings.Compare(a.ID, b.ID))
	})
	return rows
}
