package settings

import (
	"context"
	"encoding/json"
	"strings"

	"grigdesk.local/tools/client/core/internal/directory"
)

type setting struct {
	option
	ID      string
	Kind    string
	Value   any
	Confirm struct {
		On  struct{ Text string }
		Off struct{ Text string }
	}
}

type sharedProvider struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type provider struct {
	ID                   string `json:"id"`
	Name                 string `json:"name"`
	Color                string `json:"color"`
	Version              string `json:"version"`
	Latest               string `json:"latest"`
	AuthLabel            string `json:"authLabel"`
	QuotaLogin           string `json:"quotaLogin,omitempty"`
	Available            bool   `json:"available"`
	Installed            bool   `json:"installed"`
	ProbeFailed          bool   `json:"probeFailed,omitempty"`
	RequiresLinuxSandbox bool   `json:"requiresLinuxSandbox,omitempty"`
	MCP                  bool   `json:"mcp"`
	AccessProfiles       struct {
		Supported bool `json:"supported"`
	} `json:"accessProfiles"`
	Installation     *directory.Installation `json:"installation,omitempty"`
	UpdateAvailable  bool                    `json:"updateAvailable"`
	UpdateViaInstall bool                    `json:"updateViaInstall,omitempty"`
	SharedProviders  []sharedProvider        `json:"sharedProviders,omitempty"`
	Settings         []option                `json:"settings"`
	Connection       *credentialConnection   `json:"connection,omitempty"`
	Models           []directory.Model       `json:"models"`
}

type providerRecord struct {
	provider
	directory.QuotaAccess
	Controls          []setting `json:"settings"`
	Kind              string
	Requirement       string
	ConnectionEnabled bool `json:"credentialConnection"`
	Credentials       []credentialField
	Distribution      struct {
		Managed, External              bool
		InstalledVersion, InstallGroup string
	}
}

// Один ответ описывает разные мастера доступа. Существующий контракт входа
// для квот разбирается отдельно от полей декларативного подключения.
func (p *providerRecord) UnmarshalJSON(data []byte) error {
	type record providerRecord
	if err := json.Unmarshal(data, (*record)(p)); err != nil {
		return err
	}
	return json.Unmarshal(data, &p.QuotaAccess)
}

// Данные доступа, окружения, команд CLI и путей установки остаются в Go.
// Редактор общих настроек принимает только объявленные переключатели и числа.
func (p providerRecord) card(values fields) provider {
	card := p.provider
	card.RequiresLinuxSandbox = p.Requirement == "linux-bwrap"
	// Для общей поставки сравниваются версии пакета. Вложенный CLI имеет
	// собственную версию, которую нельзя сопоставлять с доступным обновлением.
	if card.Installed && p.Distribution.InstalledVersion != "" {
		card.Version = p.Distribution.InstalledVersion
	}
	// Внешнюю копию можно заменить для чатов только через подтверждение
	// установки управляемого пакета. Обычным CLI это действие не добавляем.
	install := card.Installation
	card.UpdateViaInstall = p.Distribution.Managed && p.Distribution.External &&
		card.Installed && p.Distribution.InstalledVersion != "" && card.UpdateAvailable && card.Latest != "" &&
		install != nil && install.Protocol == 2 && install.Install && !install.Update
	card.QuotaLogin = p.QuotaAccess.QuotaLogin(p.ID)
	card.Connection = p.connection()
	card.Settings = nil
	for _, control := range p.Controls {
		if !identifier.MatchString(control.ID) || control.ID == "nativeSettings" ||
			!oneOf("toggle", "number", "range")(control.Kind) {
			continue
		}
		spec := control.option
		spec.Key = p.ID + "/" + control.ID
		spec.Type = control.Kind
		spec.ConfirmOn = control.Confirm.On.Text
		spec.ConfirmOff = control.Confirm.Off.Text
		if spec.accepts(control.Value) {
			values[spec.Key] = control.Value
			card.Settings = append(card.Settings, spec)
		}
	}
	return card
}

// Состав общей поставки определяет сервер. Сохраняем порядок и подписи
// каталога даже для исполнителей, в которые ещё не выполнен вход.
func sharedProviders(records []providerRecord) map[string][]sharedProvider {
	groups := map[string][]sharedProvider{}
	for _, item := range records {
		group := item.Distribution.InstallGroup
		if group != "" && item.Distribution.Managed && identifier.MatchString(item.ID) {
			groups[group] = append(groups[group], sharedProvider{ID: item.ID, Name: item.Name})
		}
	}
	return groups
}

// У исполнителя одна операция соответствует одному полю. Подтверждение
// передаём только после явного согласия с текущим текстом декларации.
func writeControl(ctx context.Context, port int, q Query, card provider) Reply {
	if len(q.Patch) != 1 {
		return failure("invalid")
	}
	for _, spec := range card.Settings {
		next, ok := q.Patch[spec.Key]
		if !ok || spec.Disabled || !spec.accepts(next) {
			continue
		}

		prompt := spec.ConfirmOn
		if next == false || next == float64(0) {
			prompt = spec.ConfirmOff
		}
		if prompt != "" && q.Input["confirm"] != prompt {
			return failure("settingsConflict")
		}
		body := fields{
			"settingId": strings.TrimPrefix(spec.Key, q.ID+"/"),
			"value":     next,
			"confirmed": prompt != "",
		}
		raw, reason := exchange(ctx, port, "POST", "/api/providers/"+q.ID+"/settings", body)
		if reason != "" {
			return mutationError(reason)
		}
		var ack struct {
			OK       bool
			Settings []setting
		}
		if json.Unmarshal(raw, &ack) != nil || !ack.OK || ack.Settings == nil {
			return mutationError("invalid")
		}
		values := fields{}
		providerRecord{provider: card, Controls: ack.Settings}.card(values)
		return confirmed(q.Patch, values)
	}
	return failure("settingsConflict")
}

// Сверка версий запускается явным действием. После неё читаем готовый
// каталог без повторного обнаружения моделей и без запросов к квотам.
func checkVersions(ctx context.Context, port int) string {
	raw, reason := exchange(ctx, port, "POST", "/api/providers/check-updates", fields{})
	if reason != "" {
		return reason
	}

	var result struct{ Updates []struct{} }
	if json.Unmarshal(raw, &result) != nil || result.Updates == nil {
		return "invalid"
	}
	return ""
}

// Показываем также исполнителей без входа или без моделей, чтобы их можно
// было настроить. У каталога для создания чата другие критерии доступности.
func providers(ctx context.Context, port int, q Query) Reply {
	path := "/api/providers"
	if q.Kind == "read" {
		if q.Action == "check" {
			if reason := checkVersions(ctx, port); reason != "" {
				return failure(reason)
			}
		}

		// Только кнопка переобнаружения моделей сбрасывает серверный кэш.
		// Первое чтение и события ждут его готовности даже при холодном старте.
		if q.Action == "refresh" {
			path += "?refresh=1"
		} else {
			path += "?wait=1"
		}
	}

	raw, reason := exchange(ctx, port, "GET", path, nil)
	if reason != "" {
		return failure(reason)
	}
	var data struct{ Providers []providerRecord }
	if json.Unmarshal(raw, &data) != nil || data.Providers == nil {
		return failure("invalid")
	}

	values := fields{}
	cards := []provider{}
	groups := sharedProviders(data.Providers)
	for _, item := range data.Providers {
		if !identifier.MatchString(item.ID) || q.Kind == "write" && item.ID != q.ID {
			continue
		}
		card := item.card(values)
		if q.Kind == "read" {
			card.SharedProviders = nil
			if group := groups[item.Distribution.InstallGroup]; item.Distribution.Managed && len(group) > 1 {
				card.SharedProviders = group
			}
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
		return writeControl(ctx, port, q, card)
	}
	if q.Kind == "write" {
		return failure("settingsConflict")
	}
	return Reply{Values: values, Items: cards}
}
