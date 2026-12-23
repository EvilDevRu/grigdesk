package settings

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
)

type driver struct {
	ID         string                  `json:"id"`
	Name       string                  `json:"name"`
	Status     string                  `json:"status"`
	Configured bool                    `json:"configured"`
	Deleted    bool                    `json:"deleted"`
	Setup      bool                    `json:"setup"`
	Schema     map[string]trackerField `json:"schema,omitempty"`
}

type trackersView struct {
	Drivers  []driver
	Enabled  []string `json:"enabledIds"`
	Default  string
	Revision *int64
}

// Смена доски по умолчанию не должна выключать другие доски. Для записи
// используем полный набор выбора и обязательную серверную ревизию.
func trackers(ctx context.Context, port int, q Query) Reply {
	raw, reason := exchange(ctx, port, "GET", "/api/trackers", nil)
	if reason != "" {
		return failure(reason)
	}
	var data trackersView
	if json.Unmarshal(raw, &data) != nil || data.Revision == nil || data.Drivers == nil ||
		data.Enabled == nil {
		return failure("invalid")
	}

	rows := []driver{}
	values := fields{"default": data.Default}
	allowed := map[string]rule{"default": text(128)}
	for _, entry := range data.Drivers {
		if entry.ID == "own" || entry.Deleted || !identifier.MatchString(entry.ID) {
			continue
		}
		entry.Setup = len(entry.Schema) > 0
		entry.Schema = nil
		rows = append(rows, entry)
		key := "driver/" + entry.ID
		values[key] = slices.Contains(data.Enabled, entry.ID)
		allowed[key] = boolean
	}
	page := Reply{Items: rows, Values: values, Info: fields{"enabledIds": data.Enabled}}
	if q.Kind == "read" {
		return page
	}
	if !validPatch(q.Patch, allowed) {
		return failure("invalid")
	}
	pending, ok := compare(values, q.Before, q.Patch)
	if !ok {
		page.Error = "settingsConflict"
		return page
	}
	if len(pending) == 0 {
		return page
	}
	next := merged(values, pending)
	drivers := slices.Clone(data.Enabled)
	for _, row := range rows {
		if next["driver/"+row.ID] == true {
			if !slices.Contains(drivers, row.ID) {
				drivers = append(drivers, row.ID)
			}
		} else {
			drivers = slices.DeleteFunc(drivers, func(id string) bool { return id == row.ID })
		}
	}

	var selected any
	if id := next["default"].(string); id != "" {
		if !slices.Contains(drivers, id) {
			return failure("settingsChooseDriver")
		}
		selected = id
	} else if len(drivers) > 0 {
		// При пустом выборе сервер сам назначил бы первую доску. Требуем
		// явного выбора до POST, иначе подтверждение разойдётся с черновиком.
		return failure("settingsChooseDriver")
	}
	raw, reason = exchange(ctx, port, "POST", "/api/trackers/settings", fields{
		"expectedRevision": *data.Revision,
		"drivers":          drivers,
		"default":          selected,
	})
	if reason != "" {
		return mutationError(reason)
	}
	var ack struct {
		Revision int64
		Drivers  []string
		Default  string
	}
	if json.Unmarshal(raw, &ack) != nil || ack.Revision <= *data.Revision ||
		ack.Drivers == nil || !slices.Equal(ack.Drivers, drivers) || ack.Default != next["default"] {
		return mutationError("invalid")
	}
	return Reply{Values: next, Items: rows, Info: fields{"enabledIds": ack.Drivers}}
}

type network struct {
	Name string `json:"name"`
	Host string `json:"host"`
}

type address struct {
	Host string `json:"host"`
	Port int    `json:"port"`
}

type networkState struct {
	Direct struct {
		Enabled    bool
		State      string
		Addresses  []address
		Advertised []address
	}
	Networks []network
}

// Изменение набора из нескольких интерфейсов требует редактора списка.
// Не заменяем такой набор одиночным адресом, не теряем объявленные адреса.
func (s networkState) view() Reply {
	addresses := []string{}
	for _, item := range s.Direct.Addresses {
		addresses = append(addresses, fmt.Sprintf("%s:%d", item.Host, item.Port))
	}
	page := Reply{
		Info:  fields{"state": s.Direct.State, "addresses": addresses},
		Items: s.Networks,
	}
	if len(addresses) > 1 || len(s.Direct.Advertised) > 0 {
		return page
	}
	values := fields{"enabled": s.Direct.Enabled, "host": "", "port": float64(8145)}
	if len(addresses) == 1 {
		item := s.Direct.Addresses[0]
		values["host"] = item.Host
		values["port"] = float64(item.Port)
	}
	page.Values = values
	return page
}

var directRules = map[string]rule{
	"enabled": boolean,
	"host":    text(64),
	"port":    number(1, 65535),
}

// Сохранение привязано к доступным на самой машине сетям. На удалённом
// подключении запрещаем менять порт, чтобы не отрезать себе текущую связь.
func direct(ctx context.Context, port int, q Query) Reply {
	if port < 0 && q.Kind == "write" {
		return failure("settingsLocalOnly")
	}

	raw, reason := exchange(ctx, port, "GET", "/api/devices/access", nil)
	if reason != "" {
		return failure(reason)
	}
	var data networkState
	if json.Unmarshal(raw, &data) != nil || data.Direct.State == "" || data.Networks == nil {
		return failure("invalid")
	}
	page := data.view()
	if q.Kind == "read" {
		return page
	}
	if !validPatch(q.Patch, directRules) {
		return failure("invalid")
	}
	pending, ok := compare(page.Values, q.Before, q.Patch)
	if !ok {
		return Reply{Error: "settingsConflict", Values: page.Values}
	}
	if len(pending) == 0 {
		return page
	}
	next := merged(page.Values, pending)
	body := fields{"enabled": next["enabled"]}
	if next["enabled"] == true {
		if !slices.ContainsFunc(data.Networks, func(n network) bool { return n.Host == next["host"] }) {
			return failure("settingsAddressRequired")
		}
		body["addresses"] = []fields{{"host": next["host"], "port": next["port"]}}
	}
	raw, reason = exchange(ctx, port, "PUT", "/api/devices/access/direct", body)
	if reason != "" {
		return mutationError(reason)
	}
	var ack networkState
	if json.Unmarshal(raw, &ack) != nil || ack.Direct.State == "" || ack.Direct.Enabled != next["enabled"] {
		return mutationError("invalid")
	}
	return ack.view()
}
