package settings

import (
	"context"
	"encoding/json"
	"math"
	"net/url"
	"slices"
	"strconv"
	"strings"
)

type trackerLabel struct {
	Key  string `json:"key"`
	Text string `json:"text"`
}

type trackerOption struct {
	Value string       `json:"value"`
	Label trackerLabel `json:"label"`
}

type trackerField struct {
	Key       string          `json:"key"`
	Type      string          `json:"type"`
	Label     trackerLabel    `json:"label"`
	Options   []trackerOption `json:"options"`
	Secret    bool            `json:"secret"`
	Required  bool            `json:"required"`
	VisibleIf *struct {
		Field  string `json:"field"`
		Equals string `json:"equals"`
	} `json:"visibleIf,omitempty"`
	Value any `json:"value"`
}

type trackerData struct {
	Drivers  []string
	Default  *string
	Revision *int64
	Settings map[string]fields
}

type trackerForm struct {
	Revision   int64          `json:"revision"`
	Configured bool           `json:"configured"`
	Fields     []trackerField `json:"fields"`
}

// Соединение вводится в отдельном диалоге. Даже если устаревший сервер
// прислал секрет, начальное значение секретного поля всегда остаётся пустым.
func formOf(schema map[string]trackerField, values fields, revision int64, configured bool) *trackerForm {
	form := &trackerForm{Revision: revision, Configured: configured}
	for name, field := range schema {
		if !identifier.MatchString(name) || !oneOf("string", "number", "boolean", "select")(field.Type) ||
			field.Secret && field.Type != "string" {
			return nil
		}
		field.Key = name
		field.Value = nil
		if !field.Secret {
			switch v := values[name].(type) {
			case string, bool, float64:
				field.Value = v
			}
		}
		form.Fields = append(form.Fields, field)
	}
	slices.SortFunc(form.Fields, func(a, b trackerField) int {
		if diff := trackerOrder(a) - trackerOrder(b); diff != 0 {
			return diff
		}
		return strings.Compare(a.Key, b.Key)
	})
	return form
}

// Зависимые поля располагаются после выбора способа входа. Для остальных
// порядок стабилен и не зависит от порядка обхода map на стороне Go.
func trackerOrder(f trackerField) int {
	if f.Label.Key == "core.trackerPortal" {
		return 0
	}
	if f.Type == "select" {
		return 1
	}
	if f.Secret {
		return 3
	}
	return 2
}

// В адресе портала допустим явный протокол HTTP или HTTPS. Пароль и
// параметры запроса вводить в адрес вместо специальных полей нельзя.
func portal(input string) (string, bool) {
	host := strings.TrimSpace(input)
	if !strings.Contains(host, "://") {
		host = "https://" + strings.TrimPrefix(host, "//")
	}
	u, err := url.Parse(host)
	return host, err == nil && u.Hostname() != "" && u.User == nil && u.RawQuery == "" && u.Fragment == "" &&
		oneOf("http", "https")(u.Scheme)
}

// Типы сверяем с актуальным описанием драйвера. Неизвестные ключи
// и поля другого способа входа не передаются в команду проверки или записи.
func (form *trackerForm) credentials(input map[string]string) fields {
	result := fields{}
	for _, field := range form.Fields {
		raw, exists := input[field.Key]
		if field.VisibleIf != nil && input[field.VisibleIf.Field] != field.VisibleIf.Equals {
			continue
		}
		if !exists || raw == "" {
			if field.Required && (!field.Secret || !form.Configured) {
				return nil
			}
			if !field.Secret && exists && field.Type == "string" {
				result[field.Key] = ""
			}
			continue
		}
		if !text(4096)(raw) {
			return nil
		}
		switch field.Type {
		case "select":
			if !slices.ContainsFunc(field.Options, func(item trackerOption) bool {
				return raw == item.Value
			}) {
				return nil
			}
			result[field.Key] = raw
		case "boolean":
			if !oneOf("true", "false")(raw) {
				return nil
			}
			result[field.Key] = raw == "true"
		case "number":
			value, err := strconv.ParseFloat(raw, 64)
			if err != nil || math.IsInf(value, 0) || math.IsNaN(value) {
				return nil
			}
			result[field.Key] = value
		case "string":
			if field.Label.Key == "core.trackerPortal" && !field.Secret {
				value, ok := portal(raw)
				if !ok {
					return nil
				}
				raw = value
			}
			result[field.Key] = raw
		}
	}
	return result
}

// Реквизиты привязаны к текущей ревизии без изменения списка досок.
// Значения других драйверов и служебные поля ответа в окно не попадают.
func trackerSetup(ctx context.Context, port int, q Query) Reply {
	if !oneOf("form", "test", "save")(q.Action) || q.ID == "" || q.ID == "own" {
		return failure("invalid")
	}
	raw, reason := exchange(ctx, port, "GET", "/api/trackers", nil)
	if reason != "" {
		return failure(reason)
	}
	var catalog struct {
		Revision *int64
		Drivers  []driver
	}
	if json.Unmarshal(raw, &catalog) != nil || catalog.Revision == nil {
		return failure("invalid")
	}
	index := slices.IndexFunc(catalog.Drivers, func(d driver) bool {
		return d.ID == q.ID && !d.Deleted
	})
	if index < 0 || len(catalog.Drivers[index].Schema) == 0 {
		return failure("settingsConflict")
	}

	raw, reason = exchange(ctx, port, "GET", "/api/trackers/settings", nil)
	if reason != "" {
		return failure(reason)
	}
	var current trackerData
	if json.Unmarshal(raw, &current) != nil || current.Revision == nil || current.Drivers == nil {
		return failure("invalid")
	}
	if *current.Revision != *catalog.Revision || q.Action != "form" && q.Revision != *current.Revision {
		return failure("settingsConflict")
	}
	item := catalog.Drivers[index]
	form := formOf(item.Schema, current.Settings[q.ID], *current.Revision, item.Configured)
	if form == nil {
		return failure("invalid")
	}
	if q.Action == "form" {
		return Reply{Info: form}
	}
	credentials := form.credentials(q.Input)
	if credentials == nil {
		return failure("prefTrackerFields")
	}
	return sendTracker(ctx, port, q, current, credentials)
}

// Проба использует временный контекст на сервере и сама не сохраняет форму.
// При потере подтверждения сохранения повторяем только чтение каталога.
func sendTracker(ctx context.Context, port int, q Query, before trackerData, credentials fields) Reply {
	body := fields{"expectedRevision": q.Revision}
	if q.Action == "test" {
		body["driverId"] = q.ID
		body["settings"] = credentials
		raw, reason := exchange(ctx, port, "POST", "/api/trackers/test-connection", body)
		if reason != "" {
			return failure(reason)
		}
		var status struct{ OK bool }
		if json.Unmarshal(raw, &status) != nil || !status.OK {
			return failure("prefTrackerFailed")
		}
		return Reply{}
	}

	body["drivers"] = before.Drivers
	body["default"] = before.Default
	body["settings"] = fields{q.ID: credentials}
	raw, reason := exchange(ctx, port, "POST", "/api/trackers/settings", body)
	if reason != "" {
		return mutationError(reason)
	}
	var ack trackerData
	if json.Unmarshal(raw, &ack) != nil || ack.Revision == nil || *ack.Revision <= q.Revision {
		return mutationError("invalid")
	}
	return Reply{}
}
