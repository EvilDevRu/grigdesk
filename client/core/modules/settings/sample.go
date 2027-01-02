package settings

import (
	"encoding/json"
	"maps"
	"strings"
	"sync"

	"grigdesk.local/tools/client/core/catalog"
)

var samples = struct {
	sync.Mutex
	changes map[string]fields
}{changes: map[string]fields{}}

// В автономном режиме карточки берут те же модели, что и форма разговора.
// Профили приведены только для просмотра, ввод настоящих ключей отключён.
func exampleProviders() Reply {
	cards := []provider{}
	positions := make(map[string]int)
	for _, model := range catalog.Sample().Models {
		if index, exists := positions[model.Provider]; exists {
			cards[index].Models = append(cards[index].Models, model)
			continue
		}

		item := provider{
			ID:        model.Provider,
			Name:      model.Provider,
			Available: true,
			Installed: true,
		}
		item.AccessProfiles.Supported = true
		item.Models = append(item.Models, model)
		positions[model.Provider] = len(cards)
		cards = append(cards, item)
	}
	return Reply{Items: cards}
}

// Демонстрационная карточка показывает различие между профилями.
// Переключение отключено, учётных данных в примере нет.
func exampleAccess() Reply {
	return Reply{Info: accessList{
		Revision: 1,
		Active:   "a",
		Profiles: []profile{
			{ID: "a", Name: "Atlas", Method: "api", State: "ready", Revision: 1},
			{ID: "b", Name: "North", Method: "api", State: "ready", Revision: 1},
		},
		Methods: []method{{loginField: loginField{ID: "api", Label: "API", Kind: "api-key"}}},
	}}
}

// Меню автономного примера разделяет с настройками идентификаторы плагинов.
// Сетевые действия не эмулируют подключение компьютера или установку.
func examplePlugins() Reply {
	var data struct{ Plugins []manifest }
	json.Unmarshal(catalog.SampleNavigation(), &data)
	data.Plugins = append(data.Plugins,
		manifest{plugin: plugin{ID: "code", System: true, Enabled: true}},
	)
	values := fields{}
	items := []plugin{}
	for _, item := range data.Plugins {
		items = append(items, item.card(values))
	}
	return Reply{Items: items, Values: values}
}

// Для чтения в демо применяются те же ключи, единицы измерения и типы,
// что и в снимке сервера, без записей в настройки установленного приложения.
func examplePage(resource string) Reply {
	switch resource {
	case "storage":
		return decodeStorage([]byte(`{
			"revision":1,"reserveGiB":0,"maxRunGiB":0,
			"disk":{"freeBytes":206158430208,"totalBytes":549755813888},
			"policy":{"enabled":true,"temporaryHours":24,"resultDays":90,"interruptedEnabled":false,
				"interruptedDays":7,"highGiB":80,"lowGiB":60,"freeGiB":50,"warnGiB":10},
			"projects":[{"id":"atlas","title":"Atlas","projectGiB":0,"runGiB":0},
				{"id":"north","title":"North","projectGiB":96,"runGiB":8}]
		}`))
	case "storageSummary":
		return Reply{Info: storageSummary{}}
	case "prefs":
		return Reply{Values: fields{
			"gitRefreshBeforeRun":      true,
			"pipelineAutoStart":        true,
			"providerUsageAutoRefresh": false,
			"showAllModels":            false,
			"chatLiveSessions":         true,
			"chatAutoContinue":         true,
			"chatTitleEnabled":         true,
			"chatTitleModel":           "",
			"chatTitleEffort":          "",
			"chatTitleSpeed":           "",
			"chatAutoCompactWindow":    float64(200000),
			"stageAutoCompactWindow":   float64(200000),
			"runSilenceWindow":         float64(900),
			"httpCompression":          true,
			"arbiterAuto":              false,
			"arbiterAutoApply":         false,
			"arbiterAutoGates":         false,
			"arbiterAutoPublish":       false,
			"arbiterModel":             "",
			"arbiterEffort":            "",
			"arbiterSpeed":             "",
		}}
	case "plugins":
		return examplePlugins()
	case "providers":
		return exampleProviders()
	case "access":
		return exampleAccess()
	case "speechInstallation":
		return Reply{Info: fields{"managed": false, "installed": false}}
	case "speech":
		return Reply{Values: fields{
			"engine":                  "whisper",
			"videoEngine":             "whisper",
			"videoLanguage":           "",
			"language":                "auto",
			"quality":                 "balanced",
			"videoQuality":            "balanced",
			"dictionary":              "",
			"model":                   "",
			"videoModel":              "",
			"device":                  "auto",
			"computeType":             "",
			"conditionOnPreviousText": true,
			"resident":                false,
			"keepAliveMin":            float64(5),
			"vadSilenceMs":            float64(500),
		}}
	case "vpn":
		return Reply{Values: fields{"requireVpn": false, "iface": "", "probe": ""}}
	case "autostart":
		return Reply{Values: fields{"enabled": false}}
	case "logging":
		return Reply{Values: fields{"level": "inherit"}, Info: fields{"effective": "errors"}}
	case "devices":
		return Reply{Info: deviceList{Devices: []device{{ID: "sample", Name: "Atlas"}}}}
	case "processes":
		return Reply{Info: pool{Sessions: []session{}, Max: 4}}
	case "trackers":
		return Reply{Values: fields{"default": "atlas", "driver/atlas": true}, Items: []driver{
			{ID: "atlas", Name: "Atlas", Configured: true, Status: "active"},
		}}
	}
	return failure("settingsDemoOnly")
}

// Источник демо живёт до завершения процесса, в том числе после повторного
// открытия окна. Набор ключей ограничен исходным примером и схемой ресурса.
func example(q Query) Reply {
	samples.Lock()
	defer samples.Unlock()
	result := examplePage(q.Resource)
	if result.Error != "" {
		return result
	}
	maps.Copy(result.Values, samples.changes[q.Resource])
	if q.Resource == "speech" {
		result.Info = exampleSpeechInfo(result.Values)
	}
	if q.Kind == "read" {
		return result
	}

	if _, ok := compare(result.Values, q.Before, q.Patch); !ok {
		return failure("settingsConflict")
	}
	switch q.Resource {
	case "speech":
		if !validPatch(q.Patch, speechRules) || !validSpeechChoice(result, q.Patch) {
			return failure("invalid")
		}
	case "storage":
		if storageBody(result, q.Patch) == nil {
			return failure("prefStorageInvalid")
		}
	case "plugins":
		enabled, ok := q.Patch[q.ID+"/enabled"].(bool)
		if !ok || len(q.Patch) != 1 {
			return failure("invalid")
		}
		catalog.ToggleSample(q.ID, enabled)
	case "trackers":
		for key, value := range q.Patch {
			if key == "default" && !oneOf("atlas", "")(value) ||
				strings.HasPrefix(key, "driver/") && !boolean(value) {
				return failure("invalid")
			}
		}
	default:
		if !validPatch(q.Patch, resources[q.Resource].rules) {
			return failure("invalid")
		}
	}
	samples.changes[q.Resource] = merged(result.Values, q.Patch)
	if q.Resource == "speech" {
		values := maps.Clone(samples.changes[q.Resource])
		return Reply{Values: values, Info: exampleSpeechInfo(values)}
	}
	return Reply{Values: maps.Clone(samples.changes[q.Resource])}
}
