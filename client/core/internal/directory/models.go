// Package directory содержит общие правила каталога исполнителей и задач.
// Состав моделей и проверка номера не требуют подключения к серверу.
package directory

import (
	"encoding/json"
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

// CatalogTimeout включает холодную подготовку поставки в Windows (до 240 секунд)
// и проверку остальных исполнителей. Все читатели ждут одну серверную сборку.
const CatalogTimeout = 5 * time.Minute

var taskPattern = regexp.MustCompile("^[0-9]{1,19}$")
var colorPattern = regexp.MustCompile("^#[0-9a-fA-F]{6}$")

// ValidTask ограничивает номер задачи десятичной записью из каталога.
// То же правило применяется к задаче уже открытого чата.
func ValidTask(id string) bool {
	return taskPattern.MatchString(id)
}

// TaskString приводит прежние числовые номера и строки к десятичному номеру задачи.
// Целое из JSON проверяется как строка, чтобы сохранить все цифры большого номера.
func TaskString(value any) (string, bool) {
	var id string
	switch number := value.(type) {
	case string:
		id = number
	case json.Number:
		id = number.String()
	case float64:
		if number < 0 || number >= 1e19 || math.Trunc(number) != number {
			return "", false
		}
		id = strconv.FormatFloat(math.Abs(number), 'f', 0, 64)
	case int64:
		id = strconv.FormatInt(number, 10)
	}

	if !ValidTask(id) {
		return "", false
	}
	return id, true
}

type Mode struct {
	ID       string `json:"id"`
	Label    string `json:"label"`
	Hint     string `json:"hint,omitempty"`
	LabelKey string `json:"labelKey,omitempty"`
	HintKey  string `json:"hintKey,omitempty"`
	Explicit bool   `json:"requiresExplicitSelection,omitempty"`
}

type Model struct {
	AutoCompact    bool     `json:"autoCompact"`
	InTurnText     bool     `json:"inTurnText,omitempty"`
	InTurnImages   bool     `json:"inTurnImages,omitempty"`
	ID             string   `json:"id"`
	Provider       string   `json:"provider"`
	ProviderName   string   `json:"providerName,omitempty"`
	ProviderColor  string   `json:"providerColor,omitempty"`
	ProviderUpdate bool     `json:"providerUpdate,omitempty"`
	Name           string   `json:"name"`
	Aliases        []string `json:"aliases,omitempty"`
	Efforts        []string `json:"efforts"`
	DefaultEffort  string   `json:"defaultEffort,omitempty"`
	Speeds         []string `json:"chatSpeedModes"`
	Modes          []Mode   `json:"modes"`
	Context        int64    `json:"context"`
	NonChat        bool     `json:"nonChat,omitempty"`
	Hidden         bool     `json:"hidden,omitempty"`
	Extra          bool     `json:"extra,omitempty"`
	UntrustedText  bool     `json:"untrustedText,omitempty"`
	SoundDraft     bool     `json:"soundDraft,omitempty"`
}

// Installation содержит только разрешённые действия и выбранную копию.
// Команду и пути пользователь получает отдельно перед подтверждением.
type Installation struct {
	Protocol  int  `json:"lifecycleProtocol"`
	Install   bool `json:"canInstall"`
	Update    bool `json:"canUpdate"`
	Reinstall bool `json:"canReinstall"`
	Uninstall bool `json:"canUninstall"`
	Inventory struct {
		Selected string `json:"selectedId"`
	} `json:"inventory"`
}

type Provider struct {
	QuotaAccess
	Commands CommandList

	InTurn struct {
		Protocol     int
		Text         bool
		Images       bool
		Confirmation string
	}
	Capabilities struct {
		ChatAutoCompact bool
		UntrustedText   bool
		SoundDraft      bool
	}
	ID                                        string
	Type                                      any
	Name                                      any
	Color                                     any
	Version                                   string
	Latest                                    string
	Installation                              *Installation
	UpdateAvailable                           bool
	Installed                                 bool
	Available                                 bool
	ChatEnabled                               *bool
	Models                                    []Model
	Modes                                     []Mode
	PermissionModesRequiringExplicitSelection []string
	ChatSpeed                                 struct{ Modes []string }
}

// Специализированный исполнитель не участвует в чатах даже с сохранёнными моделями.
// Как в shared/chat/executorTypes.ts, неизвестный тип считаем универсальным.
func (p Provider) specialized() bool {
	kind, _ := p.Type.(string)
	return strings.TrimSpace(kind) == "3d"
}

// Допуск моделей и команд общий. Установленная программа без доступа
// может показывать квоты, но не должна предлагать новый разговор.
func (p Provider) ChatAvailable() bool {
	return p.ID != "" && p.Available && !p.specialized() && (p.ChatEnabled == nil || *p.ChatEnabled)
}

// Повторяет isTopbarProvider из shared/chat/executorTypes.ts. Временный отказ
// каталога не скрывает установленный CLI, а API-сервису нужен настроенный доступ.
func (p Provider) InTopbar() bool {
	if p.specialized() {
		return p.ID != "" && p.Available
	}

	return p.ID != "" && (p.Available || p.Installed) && (p.ChatEnabled == nil || *p.ChatEnabled)
}

// Identity оставляет только строковую подпись и цвет значка. Необязательные
// поля оформления не должны ломать загрузку моделей при смене формата.
func (p Provider) Identity() (string, string) {
	name, _ := p.Name.(string)
	color, _ := p.Color.(string)
	if !colorPattern.MatchString(color) {
		color = ""
	}

	return name, color
}

// AvailableModels собирает доступные сочетания исполнителя, модели и скорости.
// Режимы с отдельным протоколом подтверждения исключаются до показа в форме.
func AvailableModels(providers []Provider) []Model {
	var out []Model
	for _, p := range providers {
		if !p.ChatAvailable() {
			continue
		}

		name, color := p.Identity()
		for _, model := range p.Models {
			if model.ID == "" || model.NonChat || model.Hidden {
				continue
			}

			model.AutoCompact = p.Capabilities.ChatAutoCompact
			model.InTurnText = p.InTurn.Protocol == 1 && p.InTurn.Text &&
				(p.InTurn.Confirmation == "forwarded" || p.InTurn.Confirmation == "consumed")
			model.InTurnImages = model.InTurnText && p.InTurn.Images
			model.UntrustedText = p.Capabilities.UntrustedText
			model.SoundDraft = p.Capabilities.SoundDraft
			model.Provider = p.ID
			model.ProviderName = name
			model.ProviderColor = color
			model.ProviderUpdate = p.UpdateAvailable
			model.Modes = nil
			for _, m := range p.Modes {
				if !m.Explicit && !slices.Contains(p.PermissionModesRequiringExplicitSelection, m.ID) {
					model.Modes = append(model.Modes, m)
				}
			}
			speeds := model.Speeds
			model.Speeds = nil
			for _, speed := range p.ChatSpeed.Modes {
				if speed == "standard" || slices.Contains(speeds, speed) {
					model.Speeds = append(model.Speeds, speed)
				}
			}
			out = append(out, model)
		}
	}
	return out
}
