package settings

import (
	"cmp"
	"context"
	"encoding/json"
	"math"
	"reflect"
	"slices"
	"strings"
)

type option struct {
	Key           string   `json:"key"`
	Type          string   `json:"type"`
	Label         string   `json:"label"`
	Hint          string   `json:"hint,omitempty"`
	Disabled      bool     `json:"disabled,omitempty"`
	Secret        bool     `json:"secret,omitempty"`
	Min           *float64 `json:"min,omitempty"`
	Max           *float64 `json:"max,omitempty"`
	Step          *float64 `json:"step,omitempty"`
	Options       []string `json:"options,omitempty"`
	Capability    string   `json:"requiresCapability,omitempty"`
	SupportsSpeed bool     `json:"supportsSpeed,omitempty"`
	ConfirmOn     string   `json:"confirmOn,omitempty"`
	ConfirmOff    string   `json:"confirmOff,omitempty"`
}

// Декларации от адаптера считаются данными. Форма знает конечный набор
// типов и никогда не создаёт компонент или путь по тексту манифеста.
func (o option) accepts(value any) bool {
	if o.Secret {
		return false
	}
	switch o.Type {
	case "checkbox", "toggle":
		return boolean(value)
	case "number", "range":
		n, ok := value.(float64)
		if !ok || (o.Min != nil && n < *o.Min) || (o.Max != nil && n > *o.Max) {
			return false
		}
		if o.Min == nil && o.Step == nil {
			return true
		}
		base, step := 0.0, 1.0
		if o.Min != nil {
			base = *o.Min
		}
		if o.Step != nil && *o.Step > 0 {
			step = *o.Step
		}
		steps := (n - base) / step
		return math.Abs(math.Round(steps)-steps) < 1e-7
	case "select":
		return oneOf(o.Options...)(value)
	case "text", "string":
		return text(4096)(value)
	case "model":
		return validModel(value, o.SupportsSpeed)
	case "providers":
		ids, ok := value.([]any)
		if !ok {
			return false
		}
		for _, id := range ids {
			name, _ := id.(string)
			if !identifier.MatchString(name) {
				return false
			}
		}
		return true
	}
	return false
}

var modelFields = map[string]rule{
	"provider": text(128),
	"model":    text(256),
	"effort":   text(32),
	"speed":    modelSpeed,
}

// Усилие и скорость необязательны. Умолчание для скорости плагина
// передаём отсутствием ключа, а сам ключ требует явной поддержки в схеме.
func validModel(value any, supportsSpeed bool) bool {
	if value == nil {
		return true
	}
	ref, ok := value.(map[string]any)
	if !ok || !validPatch(ref, modelFields) {
		return false
	}
	provider, _ := ref["provider"].(string)
	model, _ := ref["model"].(string)
	speed, specified := ref["speed"]
	return identifier.MatchString(provider) && model != "" && (!specified || supportsSpeed && speed != "")
}

type plugin struct {
	ID           string         `json:"id"`
	IconDigest   string         `json:"iconDigest,omitempty"`
	Name         string         `json:"name"`
	Version      string         `json:"version"`
	Description  string         `json:"description"`
	System       bool           `json:"system"`
	Enabled      bool           `json:"enabled"`
	NeedsRestart bool           `json:"needsRestart"`
	Incompatible bool           `json:"incompatible"`
	Settings     []option       `json:"settings"`
	Install      *packageRecord `json:"install,omitempty"`
}

type placement struct {
	Slot    string
	Label   string
	Enabled bool
}

type manifest struct {
	plugin
	Icon          any
	Values        fields
	Placements    []placement
	Nav           struct{ Label string }
	Compatibility struct{ Status string }
}

// Ответ /plugins может содержать секретные поля, чужие entrypoints и значения
// вне схемы. Пропускаем только объявленные доступные для показа параметры.
func (m manifest) card(values fields) plugin {
	prefix := m.ID + "/"
	card := m.plugin
	card.IconDigest = m.iconDigest()
	card.Incompatible = m.Compatibility.Status == "incompatible"
	card.Name = cmp.Or(m.Name, m.Nav.Label, m.ID)
	card.Settings = nil
	if card.Install != nil && !gitSource(card.Install.Source.URL) {
		card.Install.Source.URL = ""
	}
	values[prefix+"enabled"] = m.Enabled
	for _, spec := range m.Settings {
		if !identifier.MatchString(spec.Key) || !spec.accepts(m.Values[spec.Key]) {
			continue
		}
		key := prefix + "field/" + spec.Key
		values[key] = m.Values[spec.Key]
		spec.Key = key
		card.Settings = append(card.Settings, spec)
	}
	for _, slot := range m.Placements {
		if slot.Slot == "" || strings.Contains(slot.Slot, "/") {
			continue
		}
		key := prefix + "slot/" + slot.Slot
		values[key] = slot.Enabled
		card.Settings = append(card.Settings, option{
			Key:   key,
			Label: slot.Label,
			Type:  "checkbox",
		})
	}
	return card
}

// Значения и размещения обрабатываются отдельно. При замене значений
// восстанавливаем схему из свежего GET, включая неизвестные окну типы.
func (m manifest) payload(card plugin, patch fields) fields {
	body := fields{}
	slots := fields{}
	values := fields{}
	for _, spec := range m.Settings {
		if v, ok := m.Values[spec.Key]; ok {
			values[spec.Key] = v
		}
	}
	for key, value := range patch {
		i := slices.IndexFunc(card.Settings, func(o option) bool { return o.Key == key })
		if i < 0 || !card.Settings[i].accepts(value) {
			return nil
		}
		_, tail, _ := strings.Cut(key, "/")
		kind, name, _ := strings.Cut(tail, "/")
		if kind == "slot" {
			slots[name] = value
			body["placements"] = slots
		} else {
			values[name] = value
			body["values"] = values
		}
	}
	return body
}

// Каждая операция отправляется ровно в один маршрут. Сначала сохраняются
// настройки, затем включение, поэтому отказ одного не выдаётся за успех другого.
func (m manifest) write(ctx context.Context, port int, card plugin, patch fields) Reply {
	path := "/api/plugins/" + m.ID
	key := m.ID + "/enabled"
	if enabled, ok := patch[key]; ok {
		if len(patch) != 1 || !boolean(enabled) || enabled == true && card.Incompatible {
			return failure("invalid")
		}
		raw, reason := exchange(ctx, port, "POST", path+"/toggle", fields{"enabled": enabled})
		if reason != "" {
			return mutationError(reason)
		}
		var ack struct {
			OK           bool
			Enabled      *bool
			NeedsRestart bool
		}
		if json.Unmarshal(raw, &ack) != nil || !ack.OK || ack.Enabled == nil || *ack.Enabled != enabled {
			return mutationError("invalid")
		}
		return Reply{Values: patch, Info: fields{"restart": ack.NeedsRestart}}
	}

	body := m.payload(card, patch)
	if body == nil {
		return failure("invalid")
	}
	raw, reason := exchange(ctx, port, "PUT", path+"/settings", body)
	if reason != "" {
		return mutationError(reason)
	}
	var ack struct {
		OK         bool
		Values     fields
		Placements []placement
	}
	if json.Unmarshal(raw, &ack) != nil || !ack.OK {
		return mutationError("invalid")
	}
	m.Values = ack.Values
	m.Placements = ack.Placements
	after := fields{}
	m.card(after)
	return confirmed(patch, after)
}

// Сверяем ответ по каждому ключу. Частичное подтверждение снимает только
// успешно принятые значения и не заставляет повторно сохранять их при повторе.
func confirmed(patch, after fields) Reply {
	result := Reply{Values: fields{}}
	for key, value := range patch {
		if actual, ok := after[key]; ok && reflect.DeepEqual(value, actual) {
			result.Values[key] = value
		} else {
			result.Error = "settingsNotSaved"
		}
	}
	return result
}

// Удаление плагина или параллельная смена значения блокируют отправку.
// Сравниваем только изменённые ключи, другие поля берём из текущей схемы.
func plugins(ctx context.Context, port int, q Query) Reply {
	raw, reason := exchange(ctx, port, "GET", "/api/plugins", nil)
	if reason != "" {
		return failure(reason)
	}
	var data struct{ Plugins []manifest }
	if json.Unmarshal(raw, &data) != nil || data.Plugins == nil {
		return failure("invalid")
	}

	values := fields{}
	cards := []plugin{}
	for _, item := range data.Plugins {
		if !identifier.MatchString(item.ID) || q.Kind == "write" && item.ID != q.ID {
			continue
		}
		card := item.card(values)
		if q.Kind == "read" {
			cards = append(cards, card)
			continue
		}
		pending, ok := compare(values, q.Before, q.Patch)
		if !ok {
			return Reply{Error: "settingsConflict", Values: values}
		}
		if len(pending) == 0 {
			return Reply{Values: q.Patch}
		}
		result := item.write(ctx, port, card, pending)
		if result.Error == "" {
			result.Values = q.Patch
		}
		return result
	}
	if q.Kind == "write" {
		return failure("settingsConflict")
	}
	return Reply{Values: values, Items: cards}
}
