//go:build linux && !android

package settings

import (
	"maps"
	"testing"

	"grigdesk.local/tools/client/core/catalog"
)

// Каждый ресурс демо имеет собственный снимок. Сетевые страницы и команды
// сообщают об ограничении режима, включая выдачу реальной строки привязки.
func TestSampleRead(t *testing.T) {
	for _, resource := range []string{
		"prefs", "plugins", "providers", "access", "speech", "vpn", "autostart",
		"logging", "devices", "processes", "trackers", "storage", "storageSummary",
	} {
		t.Run(resource, func(t *testing.T) {
			reply := Handle(t.Context(), 0, Query{Kind: "read", Resource: resource})
			expect(t, reply, "")
			if len(reply.Values) == 0 && reply.Info == nil && reply.Items == nil {
				t.Fatal("Пустой демонстрационный снимок")
			}
		})
	}
	for _, resource := range []string{
		"github", "telegram", "packages", "direct", "installation", "mcp", "version", "market",
	} {
		t.Run(resource, func(t *testing.T) {
			expect(t, Handle(t.Context(), 0, Query{Kind: "read", Resource: resource}), "settingsDemoOnly")
		})
	}
	expect(t, Handle(t.Context(), 0, Query{
		Kind:     "action",
		Resource: "devices",
		Action:   "pair",
		Input:    map[string]string{"name": "Планшет"},
	}), "settingsDemoOnly")
}

// Одному исполнителю соответствует одна кнопка на всех вкладках.
// После объединения в карточке должны остаться все модели этого исполнителя.
func TestSampleProviders(t *testing.T) {
	counts := make(map[string]int)
	for _, model := range catalog.Sample().Models {
		counts[model.Provider]++
	}

	for _, card := range exampleProviders().Items.([]provider) {
		if counts[card.ID] == 0 || counts[card.ID] != len(card.Models) {
			t.Fatal("Повтор карточки или потеря модели", card.ID)
		}
		delete(counts, card.ID)
	}
	if len(counts) != 0 {
		t.Fatal(counts)
	}
}

// Сохранённые в памяти значения видны при новом чтении. Снимок прежнего
// окна сохраняет свои значения, реальное подключение получает данные сервера.
func TestSampleWrite(t *testing.T) {
	samples.Lock()
	saved := maps.Clone(samples.changes)
	samples.Unlock()
	t.Cleanup(func() {
		samples.Lock()
		defer samples.Unlock()
		samples.changes = saved
	})
	for _, test := range []struct {
		resource string
		id       string
		key      string
	}{
		{"prefs", "", "showAllModels"},
		{"trackers", "", "driver/atlas"},
		{"plugins", "security-audit", "security-audit/enabled"},
	} {
		t.Run(test.resource, func(t *testing.T) {
			read := Query{Kind: "read", Resource: test.resource, ID: test.id}
			page := Handle(t.Context(), 0, read)
			expect(t, page, "")
			before, ok := page.Values[test.key].(bool)
			if !ok {
				t.Fatalf("Нет тумблера %s", test.key)
			}
			if test.resource == "plugins" {
				t.Cleanup(func() {
					catalog.ToggleSample(test.id, before)
				})
			}
			write := read
			write.Kind = "write"
			write.Before = fields{test.key: before}
			write.Patch = fields{test.key: !before}
			expect(t, Handle(t.Context(), 0, write), "")

			updated := Handle(t.Context(), 0, read)
			expect(t, updated, "")
			if updated.Values[test.key] != !before || page.Values[test.key] != before {
				t.Fatalf("Неожиданные значения тумблера: %v → %v", page.Values[test.key], updated.Values[test.key])
			}
		})
	}
	live := run(t, Query{Kind: "read", Resource: "prefs"}, get("/api/settings/prefs", `{"showAllModels":false}`))
	expect(t, live, "")
	if live.Values["showAllModels"] != false {
		t.Fatalf("Деморежим изменил чтение с сервера: %+v", live)
	}
}
