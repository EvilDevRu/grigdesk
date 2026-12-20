package workspace

import (
	"context"
	_ "embed"
	"math"
	"time"

	"grigdesk.local/tools/client/core/platform/api"
)

//go:embed resources.json
var demoResources []byte

// Суммарные поля mem.percent и mem.usedGb включают подкачку. Оставляем
// их за границей адаптера, чтобы прежние серверы не выдавали их за ОЗУ.
type memory struct {
	RAM       *float64 `json:"ramPercent,omitempty"`
	Used      *float64 `json:"ramUsedGb,omitempty"`
	Total     *float64 `json:"ramTotalGb,omitempty"`
	Free      *float64 `json:"ramFreeGb,omitempty"`
	SwapUsed  *float64 `json:"swapUsedGb,omitempty"`
	SwapTotal *float64 `json:"swapTotalGb,omitempty"`
}

type disk struct {
	Mountpoint string
	FreeGB     *float64
	DataHome   bool
}

type readings struct {
	CPU struct {
		Percent     *float64
		Cores       int
		Temperature struct{ Celsius *float64 }
	}
	Mem         memory
	Disks       []disk
	DemoHistory [][2]int
}

type sample struct {
	memory
	CPU         int      `json:"cpu"`
	Threads     int      `json:"threads,omitempty"`
	Temperature *float64 `json:"temperature,omitempty"`
	Mountpoint  string   `json:"mountpoint,omitempty"`
	DiskFree    *float64 `json:"diskFreeGb,omitempty"`
	DemoHistory [][2]int `json:"demoHistory,omitempty"`
}

func volume(value *float64) *float64 {
	if value == nil || *value < 0 {
		return nil
	}
	return value
}

// При отсутствии готового процента допустимо разделить только объёмы
// физической памяти. Нулевое значение замера отличается от его отсутствия.
func (m *memory) normalize() {
	m.Used = volume(m.Used)
	m.Free = volume(m.Free)
	m.Total = volume(m.Total)
	m.SwapUsed = volume(m.SwapUsed)
	m.SwapTotal = volume(m.SwapTotal)

	if m.RAM != nil && *m.RAM >= 0 && *m.RAM <= 100 {
		m.RAM = new(math.Round(*m.RAM))
		return
	}
	m.RAM = nil
	if m.Used != nil && m.Total != nil && *m.Total > 0 && *m.Used <= *m.Total {
		m.RAM = new(math.Round(*m.Used / *m.Total * 100))
	}
}

// Resources читает готовый снимок выбранного сервера. Для короткой панели
// нужен только диск данных GrigDesk, при отсутствии отметки выбираем корневой.
func Resources(ctx context.Context, port int, q Query) api.Page[sample] {
	if q.Kind != "poll" {
		return api.Page[sample]{Error: "invalid"}
	}

	bounded, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()

	var data readings
	if err := api.Read(bounded, port, "/api/system", demoResources, &data); err != "" {
		return api.Page[sample]{Error: err}
	}
	cpu := data.CPU
	if cpu.Percent == nil || *cpu.Percent < 0 || *cpu.Percent > 100 {
		return api.Page[sample]{Error: "invalid"}
	}

	data.Mem.normalize()
	row := sample{
		memory:      data.Mem,
		CPU:         int(math.Round(*cpu.Percent)),
		Threads:     max(0, cpu.Cores),
		Temperature: cpu.Temperature.Celsius,
	}
	if port == 0 {
		row.DemoHistory = data.DemoHistory
	}

	for _, drive := range data.Disks {
		if volume(drive.FreeGB) == nil || drive.Mountpoint == "" {
			continue
		}
		if drive.DataHome || drive.Mountpoint == "/" {
			row.Mountpoint = drive.Mountpoint
			row.DiskFree = drive.FreeGB
		}
		if drive.DataHome {
			break
		}
	}

	return api.Page[sample]{Rows: row}
}
