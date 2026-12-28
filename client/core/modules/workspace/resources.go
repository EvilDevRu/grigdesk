package workspace

import (
	"cmp"
	"context"
	_ "embed"
	"math"
	"slices"
	"strings"
	"time"

	"grigdesk.local/tools/client/core/platform/api"
)

type Query struct {
	Kind string
}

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
	TotalGB    *float64
	UsedGB     *float64
	FreeGB     *float64
	Percent    *float64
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

// Строка раздела для окна. Имена устройств, идентификаторы и пути sysfs
// сервера остаются в readings и в ответ QML не попадают.
type partition struct {
	Mountpoint string   `json:"mountpoint"`
	TotalGB    *float64 `json:"totalGb,omitempty"`
	UsedGB     *float64 `json:"usedGb,omitempty"`
	FreeGB     *float64 `json:"freeGb,omitempty"`
	Percent    *float64 `json:"percent,omitempty"`
	DataHome   bool     `json:"dataHome"`
}

type sample struct {
	memory
	CPU         int         `json:"cpu"`
	Threads     int         `json:"threads,omitempty"`
	Temperature *float64    `json:"temperature,omitempty"`
	Disks       []partition `json:"disks,omitempty"`
	DemoHistory [][2]int    `json:"demoHistory,omitempty"`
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

// before сравнивает два условия сортировки: истинное идёт раньше ложного,
// равные не меняют порядок строк.
func before(a, b bool) int {
	switch {
	case a == b:
		return 0
	case a:
		return -1
	default:
		return 1
	}
}

// Порядок разделов детерминирован. Первым идёт диск данных GrigDesk, за ним
// корневой, если он не совпал с диском данных; остальные упорядочены по
// возрастанию свободного места, при равенстве — по точке монтирования.
// Занятое место и процент приходят с сервера: резерв файловой системы не
// позволяет восстановить их из общего и свободного объёма.
func partitions(drives []disk) []partition {
	rows := make([]partition, 0, len(drives))
	for _, drive := range drives {
		if drive.Mountpoint == "" || volume(drive.FreeGB) == nil {
			continue
		}
		rows = append(rows, partition{
			Mountpoint: drive.Mountpoint,
			TotalGB:    volume(drive.TotalGB),
			UsedGB:     volume(drive.UsedGB),
			FreeGB:     drive.FreeGB,
			Percent:    volume(drive.Percent),
			DataHome:   drive.DataHome,
		})
	}

	slices.SortStableFunc(rows, func(a, b partition) int {
		if order := before(a.DataHome, b.DataHome); order != 0 {
			return order
		}
		if order := before(a.Mountpoint == "/", b.Mountpoint == "/"); order != 0 {
			return order
		}
		if order := cmp.Compare(*a.FreeGB, *b.FreeGB); order != 0 {
			return order
		}
		return strings.Compare(a.Mountpoint, b.Mountpoint)
	})
	return rows
}

// Resources читает готовый снимок выбранного сервера и передаёт окну
// процессор, физическую память и упорядоченный список разделов.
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
		Disks:       partitions(data.Disks),
	}
	if port == 0 {
		row.DemoHistory = data.DemoHistory
	}

	return api.Page[sample]{Rows: row}
}
