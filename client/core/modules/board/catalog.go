package board

import (
	"bytes"
	"cmp"
	"context"
	"encoding/base64"
	"image/png"
	"slices"
	"strings"
	"sync"

	"grigdesk.local/tools/client/core/internal/directory"
	"grigdesk.local/tools/client/core/platform/transport"
)

type Driver struct {
	ID           string       `json:"id"`
	Name         string       `json:"name"`
	Generation   *int64       `json:"generation"`
	DataRevision int64        `json:"dataRevision"`
	Logo         string       `json:"logoUrl"`
	Capabilities Capabilities `json:"capabilities"`
	inactive     bool
}

type catalogData struct {
	Drivers    []Driver
	EnabledIDs []string
	ActiveIDs  []string
	Default    string
	ExternalID string
}

// Каталог задаёт порядок включённых источников. Пустой выбор — штатное
// состояние, а отсутствующий пакет остаётся видимым с ошибкой своего подключения.
func catalog(ctx context.Context, port int, icons bool) ([]Driver, string, string) {
	var data catalogData
	if failure := readJSON(ctx, port, "/api/trackers", transport.Options{}, &data); failure != "" {
		return nil, "", failure
	}
	ids := data.EnabledIDs
	if ids == nil {
		ids = data.ActiveIDs
	}
	if ids == nil || data.Drivers == nil {
		return nil, "", "invalid"
	}
	byID := make(map[string]Driver)
	for _, item := range data.Drivers {
		if _, exists := byID[item.ID]; exists || !validDriver(item.ID) {
			return nil, "", "invalid"
		}
		byID[item.ID] = item
	}

	rows := make([]Driver, 0, len(ids))
	seen := make(map[string]bool)
	for _, id := range ids {
		if seen[id] || !validDriver(id) {
			return nil, "", "invalid"
		}
		seen[id] = true
		item := byID[id]
		item.ID = id
		item.inactive = data.ActiveIDs != nil && !slices.Contains(data.ActiveIDs, id)
		item.Name = cmp.Or(strings.TrimSpace(item.Name), id)
		if icons {
			item.Logo = logo(ctx, port, id, item.Logo)
		}
		rows = append(rows, item)
	}
	main := cmp.Or(data.Default, data.ExternalID)
	if !seen[main] {
		main = ""
	}
	return rows, main, ""
}

// Полка и таймеры читают до двух досок одновременно. Результаты остаются
// в порядке каталога, при уходе из раздела не начинаем следующую ветку.
func readBranches[T any](ctx context.Context, drivers []Driver, read func(Driver) T) []T {
	parts := make([]T, len(drivers))
	jobs := make(chan int, len(drivers))
	for i := range drivers {
		jobs <- i
	}
	close(jobs)

	var wait sync.WaitGroup
	for range min(len(drivers), 2) {
		wait.Go(func() {
			for i := range jobs {
				if ctx.Err() != nil {
					return
				}
				parts[i] = read(drivers[i])
			}
		})
	}
	wait.Wait()
	return parts
}

// Драйвер не задаёт адрес загрузки картинки в Qt. Путь пакета проверяем
// до запроса, изображение передаём в окно только в виде небольшого PNG.
func logo(ctx context.Context, port int, id, raw string) string {
	const dataURI = "data:image/png;base64,"
	prefix := "/api/trackers/" + id + "/logo/"
	var body []byte
	switch {
	case strings.HasPrefix(raw, dataURI) && len(raw) < 48<<10:
		var err error
		body, err = base64.StdEncoding.DecodeString(strings.TrimPrefix(raw, dataURI))
		if err != nil {
			return ""
		}
	case strings.HasPrefix(raw, prefix) && directory.ValidScope(strings.TrimPrefix(raw, prefix)):
		body, _ = transport.Get(ctx, port, raw)
	default:
		return ""
	}
	if len(body) > 256<<10 {
		return ""
	}
	config, err := png.DecodeConfig(bytes.NewReader(body))
	if err != nil || config.Width > 512 || config.Height > 512 {
		return ""
	}
	if _, err := png.Decode(bytes.NewReader(body)); err != nil {
		return ""
	}
	return dataURI + base64.StdEncoding.EncodeToString(body)
}
