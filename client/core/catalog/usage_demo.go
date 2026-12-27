package catalog

import (
	"maps"
	"sync"
	"time"

	"grigdesk.local/tools/client/core/internal/directory"
	"grigdesk.local/tools/client/core/platform/api"
)

var demoResetTime = time.Now().Add(-18 * time.Minute)

var demoUsage struct {
	sync.Mutex
	rows readings
}

// В примере первая проверка Qwen добавляет отсутствующий замер. Сроки привязаны
// к первому открытию панели и не сдвигаются при повторном чтении кэша.
func sampleUsage(id string) api.Page[readings] {
	demoUsage.Lock()
	defer demoUsage.Unlock()

	now := time.Now()
	if demoUsage.rows == nil {
		codex := sampleReading(now.Add(-time.Minute), 72, 41)
		codex.AvailableResets = new(2)
		demoUsage.rows = readings{
			"Codex":  codex,
			"Claude": sampleReading(now.Add(-2*time.Minute), 8, 64),
		}
	}
	if id == "" {
		return api.Page[readings]{Rows: maps.Clone(demoUsage.rows)}
	}

	row, exists := demoUsage.rows[id]
	if !exists {
		if id != "Qwen" {
			return api.Page[readings]{Error: "invalid"}
		}

		row = sampleReading(now, 93, 82)
		row.Lines = row.Lines[1:]
	}

	row.MeasuredAt = now.UnixMilli()
	demoUsage.rows[id] = row
	return api.Page[readings]{Rows: readings{id: row}}
}

// Пример использует те же единицы остатка и времени, что и проекция сервера.
// Ни чтение, ни ручная проверка не требуют подключения к аккаунтам.
func sampleReading(at time.Time, session, week float64) directory.Usage {
	return directory.Usage{
		State:      "ok",
		MeasuredAt: at.UnixMilli(),
		Lines: []directory.UsageLine{
			{
				Period:    "fiveHours",
				Remaining: &session,
				ResetsAt:  at.Add(103 * time.Minute).UnixMilli(),
			},
			{
				Period:    "week",
				Remaining: &week,
				ResetsAt:  at.Add(78 * time.Hour).UnixMilli(),
			},
		},
	}
}
