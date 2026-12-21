package catalog

import (
	"bytes"
	"encoding/json"
	"testing"
)

// Меню демонстрации получает новое состояние тумблера, сохраняя исходный
// JSON и остальные карточки. После теста возвращаем прежние значения.
func TestToggleSampleNavigation(t *testing.T) {
	const id = "security-audit"
	samplePlugins.Lock()
	previous, found := samplePlugins.enabled[id]
	samplePlugins.Unlock()
	t.Cleanup(func() {
		samplePlugins.Lock()
		defer samplePlugins.Unlock()
		if found {
			samplePlugins.enabled[id] = previous
		} else {
			delete(samplePlugins.enabled, id)
		}
	})
	original := bytes.Clone(navigation)
	for _, enabled := range []bool{false, true} {
		ToggleSample(id, enabled)
		var data struct {
			Plugins []struct {
				ID      string
				Enabled *bool
			}
		}
		if err := json.Unmarshal(SampleNavigation(), &data); err != nil {
			t.Fatal(err)
		}
		states := map[string]*bool{}
		for _, plugin := range data.Plugins {
			states[plugin.ID] = plugin.Enabled
		}
		if states[id] == nil || *states[id] != enabled || states["inbox"] == nil || !*states["inbox"] {
			t.Fatalf("Неожиданное состояние демонстрационного меню: %s", SampleNavigation())
		}
	}
	if !bytes.Equal(navigation, original) {
		t.Fatal("Исходный каталог изменился")
	}
}
