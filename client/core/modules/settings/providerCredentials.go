package settings

import (
	"context"
	"encoding/json"
	"regexp"
	"slices"
	"strings"
)

type credentialOption struct {
	Value    string `json:"value"`
	Label    string `json:"label"`
	LabelKey string `json:"labelKey,omitempty"`
}

type credentialField struct {
	Env     string             `json:"env"`
	Kind    string             `json:"-"`
	Set     bool               `json:"set"`
	InFile  *bool              `json:"inFile"`
	Value   string             `json:"value,omitempty"`
	Options []credentialOption `json:"options,omitempty"`
	When    json.RawMessage    `json:"-"`
}

func (f *credentialField) UnmarshalJSON(data []byte) error {
	type field credentialField
	raw := struct {
		*field
		Kind string
		When json.RawMessage
	}{field: (*field)(f)}
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	f.Kind, f.When = raw.Kind, raw.When
	return nil
}

type credentialConnection struct {
	Secret credentialField  `json:"secret"`
	Choice *credentialField `json:"choice,omitempty"`
}

var credentialName = regexp.MustCompile(`^[A-Z_][A-Z0-9_]{0,127}$`)
var credentialLabel = regexp.MustCompile(`^prefCredential[A-Za-z]+$`)
var credentialChoice = regexp.MustCompile(`^[A-Za-z0-9._:-]{1,64}$`)

// Общая форма подключения принимает один обязательный ключ и необязательный
// список выбора. Значения и маски секрета отбрасываются даже у старого сервера.
func (p providerRecord) connection() *credentialConnection {
	if p.Kind != "api" || !p.ConnectionEnabled || p.AccessProfiles.Supported ||
		p.QuotaAccess.QuotaLogin(p.ID) != "" {
		return nil
	}
	form := &credentialConnection{}
	for _, field := range p.Credentials {
		if !credentialName.MatchString(field.Env) || len(field.When) > 0 {
			return nil
		}
		switch {
		case field.Kind == "secret" && form.Secret.Env == "":
			field.Value, field.Options = "", nil
			form.Secret = field
		case field.Kind == "choice" && form.Choice == nil && len(field.Options) > 0:
			seen := map[string]bool{}
			for i, option := range field.Options {
				if !credentialChoice.MatchString(option.Value) || seen[option.Value] || option.Label == "" {
					return nil
				}
				seen[option.Value] = true
				if !credentialLabel.MatchString(option.LabelKey) {
					field.Options[i].LabelKey = ""
				}
			}
			if !seen[field.Value] {
				field.Value = field.Options[0].Value
			}
			form.Choice = &field
		default:
			return nil
		}
	}
	if form.Secret.Env == "" || form.Choice != nil && form.Choice.Env == form.Secret.Env {
		return nil
	}
	return form
}

// Запись сверяется со свежей декларацией и передаёт только изменённые поля.
// Удаление выполняется отдельной командой и только для ключа в файле сервера.
func (f *credentialConnection) changes(q Query) fields {
	if f == nil {
		return nil
	}
	if q.Action == "remove" && len(q.Input) == 0 && f.Secret.Set &&
		f.Secret.InFile != nil && *f.Secret.InFile {
		return fields{f.Secret.Env: nil}
	}
	if q.Action != "save" {
		return nil
	}

	changes := fields{}
	for name, value := range q.Input {
		switch {
		case name == f.Secret.Env && text(4096)(value) && strings.TrimSpace(value) != "" &&
			!strings.ContainsAny(value, "\r\n"):
			changes[name] = strings.TrimSpace(value)
		case f.Choice != nil && name == f.Choice.Env:
			if !slices.ContainsFunc(f.Choice.Options, func(option credentialOption) bool {
				return option.Value == value
			}) {
				return nil
			}
			changes[name] = value
		default:
			return nil
		}
	}
	if !f.Secret.Set && changes[f.Secret.Env] == nil {
		return nil
	}
	return changes
}

// Для подключения используется отдельное действие настроек. Ответ сервера
// подтверждает запись, состояние карточки приходит только через чтение каталога.
func saveProviderCredentials(ctx context.Context, port int, q Query) Reply {
	if !identifier.MatchString(q.ID) || !oneOf("save", "remove")(q.Action) {
		return failure("invalid")
	}

	raw, reason := exchange(ctx, port, "GET", "/api/providers?wait=1", nil)
	if reason != "" {
		return failure(reason)
	}
	var catalog struct{ Providers []providerRecord }
	if json.Unmarshal(raw, &catalog) != nil || catalog.Providers == nil {
		return failure("invalid")
	}
	for _, card := range catalog.Providers {
		if card.ID != q.ID {
			continue
		}
		values := card.connection().changes(q)
		if len(values) == 0 {
			return failure("prefCredentialInvalid")
		}
		raw, reason = exchange(ctx, port, "POST", "/api/providers/"+q.ID+"/credentials", fields{"values": values})
		if reason != "" {
			return mutationError(reason)
		}
		var ack struct{ OK bool }
		if json.Unmarshal(raw, &ack) != nil || !ack.OK {
			return mutationError("invalid")
		}
		return Reply{Info: fields{"saved": true}}
	}
	return failure("prefCredentialInvalid")
}
