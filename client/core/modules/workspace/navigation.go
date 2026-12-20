package workspace

import (
	"context"
	_ "embed"
	"encoding/json"

	"grigdesk.local/tools/client/core/internal/navigation"
	"grigdesk.local/tools/client/core/platform/api"
	"grigdesk.local/tools/client/core/platform/transport"
)

//go:embed navigation.json
var demoNavigation []byte

// В QML уходят только подписи, место и описание. Адрес страницы, код плагина,
// его настройки, учётные данные и ссылки на файлы иконок клиенту не нужны.
func menuItems(raw []byte, reserved []string) api.Page[[]navigation.Item] {
	var data struct{ Plugins []navigation.Plugin }
	if json.Unmarshal(raw, &data) != nil || data.Plugins == nil {
		return api.Page[[]navigation.Item]{Error: "invalid"}
	}

	return api.Page[[]navigation.Item]{Rows: navigation.Menu(data.Plugins, reserved)}
}

// Список плагинов не блокирует получение переписки и моделей. Для локального
// сервера при ошибке остаются основные разделы и терминал, без примеров из демо.
func Navigation(ctx context.Context, port int, reserved []string) api.Page[[]navigation.Item] {
	if port == 0 {
		return menuItems(demoNavigation, reserved)
	}
	raw, err := transport.Get(ctx, port, "/api/plugins")
	if err != "" {
		return api.Page[[]navigation.Item]{Error: err}
	}
	return menuItems(raw, reserved)
}
