package board

import (
	"context"
	"strings"
	"sync"
	"time"

	"grigdesk.local/tools/client/core/platform/transport"
)

type shelfRow struct {
	Title  string `json:"title"`
	Detail string `json:"detail"`
}

// Полка независима от фильтров доски. Задача может остаться на ней после
// выхода из всех ролей, поэтому заголовок берём из самой записи полки.
func shelfList(ctx context.Context, port int) Page {
	if port == 0 {
		return exampleShelf()
	}
	drivers, _, failure := catalog(ctx, port, false)
	if failure != "" {
		return Page{Error: failure}
	}
	parts := make([][]shelfRow, len(drivers))
	jobs := make(chan int, len(drivers))
	for i := range drivers {
		jobs <- i
	}
	close(jobs)

	var wait sync.WaitGroup
	for range min(len(drivers), 2) {
		wait.Go(func() {
			for i := range jobs {
				parts[i] = readShelf(ctx, port, drivers[i])
			}
		})
	}
	wait.Wait()

	rows := []shelfRow{}
	var unavailable []string
	for i, part := range parts {
		if part == nil {
			unavailable = append(unavailable, drivers[i].Name)
		}
		rows = append(rows, part...)
	}
	return Page{Rows: rows, Unavailable: unavailable}
}

// Источник полки сверяем с актуальным контекстом до передачи заголовков.
// Медленное подключение не должно задержать панель до общего таймаута.
func readShelf(ctx context.Context, port int, d Driver) []shelfRow {
	if d.Generation == nil {
		return nil
	}
	bounded, cancel := context.WithTimeout(ctx, 6*time.Second)
	defer cancel()
	q := Query{Driver: d.ID, Generation: d.Generation}
	var data personalData
	opts := transport.Options{Generation: d.Generation}
	failure := readJSON(bounded, port, q.prefix()+"/task-shelf", opts, &data)
	if failure != "" || !scopePattern.MatchString(data.Scope) {
		return nil
	}
	q.Source = d.ID + "@" + data.Scope
	if data.marks(q, "shelf") == nil {
		return nil
	}
	if _, failure := confirm(bounded, port, q); failure != "" {
		return nil
	}
	rows := make([]shelfRow, 0, len(data.Entries))
	for _, entry := range data.Entries {
		title := strings.TrimSpace(entry.Title)
		if title == "" {
			title = "#" + entry.TaskID
		}
		rows = append(rows, shelfRow{Title: title, Detail: d.Name + " · #" + entry.TaskID})
	}
	return rows
}
