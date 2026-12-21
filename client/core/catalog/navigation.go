package catalog

import (
	_ "embed"
	"encoding/json"
	"sync"
)

//go:embed navigation.json
var navigation []byte

var samplePlugins = struct {
	sync.Mutex
	enabled map[string]bool
}{enabled: map[string]bool{}}

// Меню и настройки используют один набор плагинов деморежима. Исходный
// пример неизменяем, обновление отражается в следующем снимке этой сессии.
func SampleNavigation() []byte {
	samplePlugins.Lock()
	defer samplePlugins.Unlock()
	if len(samplePlugins.enabled) == 0 {
		return navigation
	}

	var data map[string]json.RawMessage
	var items []map[string]any
	if json.Unmarshal(navigation, &data) != nil || json.Unmarshal(data["plugins"], &items) != nil {
		return navigation
	}
	for _, item := range items {
		id, ok := item["id"].(string)
		if !ok {
			continue
		}
		if enabled, ok := samplePlugins.enabled[id]; ok {
			item["enabled"] = enabled
		}
	}

	data["plugins"], _ = json.Marshal(items)
	raw, _ := json.Marshal(data)
	return raw
}

// Включение демонстрационного плагина обновляет только локальный пример.
// Никакие файлы и рабочие профили не меняются.
func ToggleSample(id string, enabled bool) {
	samplePlugins.Lock()
	defer samplePlugins.Unlock()
	samplePlugins.enabled[id] = enabled
}
