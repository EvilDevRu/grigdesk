//go:build linux && !android

package workspace

import (
	"bytes"
	"encoding/json"
	"slices"
	"testing"
)

// Скрытые, несовместимые и повторные записи должны исчезнуть из обеих панелей.
// Проверяем также порядок терминала и отсутствие служебных данных в проекции.
func TestNavigation(t *testing.T) {
	raw := []byte(`{"plugins":[
        {"id":"db","system":true,"enabled":false,"nav":{"path":"/db"}},
        {"id":"custom","enabled":true,"nav":{"group":"dock","path":"/ignored","label":"A","order":80},
         "icon":"file:///private","values":{"token":"private"},"entrypoints":{"web":{"url":"private"}}},
        {"id":"custom","enabled":true,"nav":{"path":"/duplicate"}},
        {"id":"terminal","enabled":true,"nav":{"path":"/replacement"}},
        {"id":"chats","enabled":true,"nav":{"path":"/duplicate"}},
        {"id":"../demo","enabled":true,"nav":{"path":"/unknown"}},
        {"id":"ssh","enabled":true,"nav":{"path":"/untrusted"}},
        {"id":"hidden","enabled":true,"compatibility":{"status":"incompatible"},"nav":{"path":"/bad"}},
        {"id":"code","enabled":true,"system":true,"nav":{"path":"/code"}},
        {"id":"legacy","enabled":true,"nav":{"path":"/misc","group":"unknown"}},
        {"id":"silent","enabled":true,"nav":null}
    ]}`)
	result := menuItems(raw, []string{"chats"})
	if result.Error != "" {
		t.Fatal(result)
	}
	entries := result.Rows
	var ordered []string
	for _, item := range entries {
		ordered = append(ordered, item.Group+"/"+item.ID)
	}
	if !slices.Equal(ordered, []string{"dock/code", "dock/terminal", "dock/custom", "rail/legacy"}) {
		t.Fatal(ordered)
	}
	public, _ := json.Marshal(entries)
	if bytes.Contains(public, []byte("private")) || bytes.Contains(public, []byte("/ignored")) {
		t.Fatal("Параметры плагина попали в разметку")
	}
	if menuItems([]byte(`{"plugins":null}`), nil).Error != "invalid" {
		t.Fatal("Отказ каталога принят за пустой список")
	}
}
