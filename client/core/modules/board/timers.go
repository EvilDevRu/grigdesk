package board

import (
	"context"
	"strings"

	"grigdesk.local/tools/client/core/platform/transport"
)

type timerRow struct {
	Driver     string `json:"driver"`
	Name       string `json:"name"`
	Source     string `json:"source"`
	Generation *int64 `json:"generation"`
	ID         string `json:"id"`
	Key        string `json:"key"`
	Title      string `json:"title"`
	Started    int64  `json:"started"`
	Elapsed    int64  `json:"elapsed"`
}

// В заголовок передаём только однозначные адреса. Два разных владельца
// вправе иметь один номер, повтор одной пары исказил бы счётчик и действия.
func timers(ctx context.Context, port int, background bool) Page {
	var data struct {
		Timers      []timerRow
		Unavailable []string
	}
	options := transport.Options{Background: background}
	if failure := readJSON(ctx, port, "/api/trackers/timers", options, &data); failure != "" {
		return Page{Error: failure}
	}
	if data.Timers == nil || data.Unavailable == nil {
		return Page{Error: "invalid"}
	}

	for _, id := range data.Unavailable {
		if !validDriver(id) {
			return Page{Error: "invalid"}
		}
	}
	seen := make(map[string]bool)
	for _, item := range data.Timers {
		key := item.Source + ":" + item.ID
		if !validDriver(item.Driver) || !validSource(item.Driver, item.Source) ||
			item.Generation == nil || *item.Generation < 0 || !numberPattern.MatchString(item.ID) ||
			strings.TrimSpace(item.Title) == "" || item.Started < 0 || item.Elapsed < 0 || seen[key] {
			return Page{Error: "invalid"}
		}
		seen[key] = true
	}

	return Page{Rows: data.Timers, Unavailable: data.Unavailable}
}
