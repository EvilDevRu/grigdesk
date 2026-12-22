package board

import (
	"context"
	"net/http"
	"slices"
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

type timerBranch struct {
	generation int64
	revision   int64
	rows       []timerRow
	incomplete bool
}

// В шапке остаются только адрес и подпись задачи. Полный текст, роли
// и прочие поля снимка не передаются из Go в состояние окна.
func timerFor(driver Driver, source string, task Task) timerRow {
	return timerRow{
		Driver:     driver.ID,
		Name:       driver.Name,
		Source:     source,
		Generation: driver.Generation,
		ID:         task.ID,
		Key:        task.Key,
		Title:      task.Title,
		Started:    task.Started,
		Elapsed:    task.Elapsed,
	}
}

// В заголовок передаём только однозначные адреса. Два разных владельца
// вправе иметь один номер, повтор одной пары исказил бы счётчик и действия.
func timers(ctx context.Context, port int, background bool) Page {
	var data struct {
		Timers      []timerRow
		Unavailable []string
	}
	var problem transport.Problem
	options := transport.Options{
		Background: background,
		Problem:    &problem,
	}
	if failure := readJSON(ctx, port, "/api/trackers/timers", options, &data); failure != "" {
		if problem.StatusCode == http.StatusNotFound && (problem.Error == "" || problem.Error == "not_found") {
			return timersFromBoards(ctx, port, background)
		}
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

// Старый сервер отдаёт таймеры только в снимках. Объединяем роли тем
// же способом, что и на доске, включая задачи без исполнителя.
func readTimerBranch(ctx context.Context, port int, driver Driver, background bool) *timerBranch {
	if driver.inactive || driver.Generation == nil || *driver.Generation < 0 {
		return nil
	}

	q := Query{
		Driver:     driver.ID,
		Generation: driver.Generation,
		Background: background,
	}
	data, failure := readSnapshot(ctx, port, q)
	if failure != "" || data.Source == "" || !data.Capabilities.Timer {
		return nil
	}

	tasks, failure := data.rows()
	if failure != "" {
		return nil
	}

	part := &timerBranch{
		generation: *driver.Generation,
		revision:   driver.DataRevision,
	}
	for _, task := range tasks {
		if !task.TimerKnown {
			part.incomplete = true
		} else if task.Running {
			part.rows = append(part.rows, timerFor(driver, data.Source, task))
		}
	}

	return part
}

// Пока загружалась соседняя доска, состав подключений или владелец
// могли измениться. Сверяем источник повторно до включения быстрой паузы.
func timersFromBoards(ctx context.Context, port int, background bool) Page {
	drivers, _, failure := catalog(ctx, port, false)
	if failure != "" {
		return Page{Error: failure}
	}

	drivers = slices.DeleteFunc(drivers, func(driver Driver) bool {
		return !driver.Capabilities.Timer
	})
	if len(drivers) == 0 {
		return Page{Rows: []timerRow{}}
	}

	parts := readBranches(ctx, drivers, func(driver Driver) *timerBranch {
		return readTimerBranch(ctx, port, driver, background)
	})
	byID := make(map[string]*timerBranch, len(drivers))
	for i, driver := range drivers {
		byID[driver.ID] = parts[i]
	}

	current, _, failure := catalog(ctx, port, false)
	if failure != "" {
		return Page{Error: failure}
	}

	rows := []timerRow{}
	var unavailable []string
	for _, driver := range current {
		if !driver.Capabilities.Timer {
			continue
		}

		part := byID[driver.ID]
		if part == nil || driver.inactive || driver.Generation == nil ||
			*driver.Generation != part.generation || driver.DataRevision != part.revision {
			unavailable = append(unavailable, driver.ID)
			continue
		}
		rows = append(rows, part.rows...)
		if part.incomplete {
			unavailable = append(unavailable, driver.ID)
		}
	}

	return Page{
		Rows:        rows,
		Unavailable: unavailable,
	}
}
