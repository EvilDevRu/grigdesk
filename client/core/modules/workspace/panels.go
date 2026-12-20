package workspace

import (
	"cmp"
	"context"
	"encoding/json"
	"regexp"
	"slices"
	"strings"

	"grigdesk.local/tools/client/core/platform/api"
	"grigdesk.local/tools/client/core/platform/transport"
)

type Query struct {
	Kind    string
	Filter  string
	Project string
}

// В строки не попадают пароли, адреса серверов, команды контейнеров, тексты
// входящих и содержимое файлов. Панели не открывают соединений SSH или БД.
type panelItem struct {
	Title  string `json:"title"`
	Detail string `json:"detail"`
}

var panelFeeds = map[string]struct{ path, key string }{
	"inbox":  {"/api/inbox", "items"},
	"shelf":  {"/api/tracker/task-shelf", "entries"},
	"ssh":    {"/api/ssh/connections", "connections"},
	"db":     {"/api/db/profiles", "profiles"},
	"docker": {"/api/docker/overview", "containers"},
}

type panelEntry map[string]any

func (v panelEntry) text(key string) string {
	value, _ := v[key].(string)
	return value
}

func info(a, b string) string {
	if a == "" || b == "" {
		return a + b
	}
	return a + " · " + b
}

// Для каждой панели перечислены доступные для показа поля. Остальные
// данные остаются внутри адаптера и не попадают в общий список строк.
func (v panelEntry) item(id string) panelItem {
	switch id {
	case "shelf":
		return panelItem{v.text("title"), "#" + v.text("taskId")}
	case "inbox":
		source, _ := v["source"].(map[string]any)
		channel, _ := v["channel"].(map[string]any)
		title := cmp.Or(v.text("title"), panelEntry(source).text("title"), panelEntry(channel).text("label"))
		return panelItem{title, info(v.text("project"), v.text("status"))}
	case "ssh":
		return panelItem{v.text("label"), info(v.text("projectId"), v.text("role"))}
	case "db":
		return panelItem{v.text("label"), info(v.text("projectId"), v.text("engine"))}
	case "docker":
		return panelItem{v.text("name"), info(v.text("image"), v.text("state"))}
	}
	return panelItem{}
}

// Обе панели читаются только после выбора. Имя из каталога никогда не используется
// как URL. Неизвестный модуль открывает свою карточку в интерфейсе, без запроса.
func Panel(ctx context.Context, port int, q Query) api.Page[[]panelItem] {
	if q.Kind != "list" {
		return api.Page[[]panelItem]{Error: "invalid"}
	}
	if q.Filter == "routes" {
		return publishedRoutes(ctx, port, q.Project)
	}
	feed, ok := panelFeeds[q.Filter]
	if !ok {
		return api.Page[[]panelItem]{Error: "invalid"}
	}

	var payload map[string]json.RawMessage
	raw := demoNavigation
	key := q.Filter
	if port != 0 {
		body, err := transport.Get(ctx, port, feed.path)
		if err != "" {
			return api.Page[[]panelItem]{Error: err}
		}
		raw, key = body, feed.key
	}

	var entries []panelEntry
	if json.Unmarshal(raw, &payload) != nil || json.Unmarshal(payload[key], &entries) != nil || entries == nil {
		return api.Page[[]panelItem]{Error: "invalid"}
	}

	rows := make([]panelItem, 0, len(entries))
	for _, v := range entries {
		item := v.item(q.Filter)
		if item.Title == "" && item.Detail == "" {
			return api.Page[[]panelItem]{Error: "invalid"}
		}
		rows = append(rows, item)
	}
	return api.Page[[]panelItem]{Rows: rows}
}

var profileID = regexp.MustCompile(`^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,127}$`)
var revisionHash = regexp.MustCompile(`^[a-f0-9]{64}$`)

// Из опубликованного каталога берём только имена маршрутов выбранного профиля.
// Запросов исходников, черновиков и инструкций этапов для этого списка нет.
func publishedRoutes(ctx context.Context, port int, profile string) api.Page[[]panelItem] {
	if !profileID.MatchString(profile) {
		return api.Page[[]panelItem]{Error: "invalid"}
	}
	names := []string{"review", "release"}
	if port != 0 {
		prefix := "/api/routes/" + profile
		raw, err := transport.Get(ctx, port, prefix+"/revisions")
		if err != "" {
			return api.Page[[]panelItem]{Error: err}
		}
		var rev struct{ Profile, CurrentCatalogHash string }
		if json.Unmarshal(raw, &rev) != nil || rev.Profile != profile {
			return api.Page[[]panelItem]{Error: "invalid"}
		}
		if rev.CurrentCatalogHash == "" {
			return api.Page[[]panelItem]{Rows: []panelItem{}}
		}
		if !revisionHash.MatchString(rev.CurrentCatalogHash) {
			return api.Page[[]panelItem]{Error: "invalid"}
		}
		raw, err = transport.Get(ctx, port, prefix+"/catalog/"+rev.CurrentCatalogHash)
		if err != "" {
			return api.Page[[]panelItem]{Error: err}
		}
		var data struct {
			CatalogHash string
			Catalog     struct {
				Profile string
				Routes  map[string]string
			}
		}
		if json.Unmarshal(raw, &data) != nil || data.CatalogHash != rev.CurrentCatalogHash ||
			data.Catalog.Profile != profile || data.Catalog.Routes == nil {
			return api.Page[[]panelItem]{Error: "invalid"}
		}
		names = nil
		for name := range data.Catalog.Routes {
			names = append(names, name)
		}
	}
	slices.Sort(names)
	rows := []panelItem{}
	for _, name := range names {
		rows = append(rows, panelItem{strings.TrimSpace(name), profile})
	}
	return api.Page[[]panelItem]{Rows: rows}
}
