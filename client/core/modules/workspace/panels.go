package workspace

import (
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

type panelItem struct {
	Title  string `json:"title"`
	Detail string `json:"detail"`
}

// Общая панель читает только опубликованные маршруты. Остальные разделы
// используют собственные запросы, произвольный путь из меню не принимается.
func Panel(ctx context.Context, port int, q Query) api.Page[[]panelItem] {
	if q.Kind != "list" || q.Filter != "routes" {
		return api.Page[[]panelItem]{Error: "invalid"}
	}
	return publishedRoutes(ctx, port, q.Project)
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
		rows = append(rows, panelItem{Title: strings.TrimSpace(name), Detail: profile})
	}
	return api.Page[[]panelItem]{Rows: rows}
}
