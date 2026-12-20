//go:build linux && !android

package workspace

import (
	"encoding/json"
	"io"
	"net/http"
	"reflect"
	"strings"
	"testing"

	"grigdesk.local/tools/client/core/internal/testserver"
)

// Даже с общей памятью и несколькими дисками в окне нужны только физическое
// ОЗУ и раздел папки данных. Сетевые параметры и имена устройств не передаются.
func TestResources(t *testing.T) {
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		if path != "/api/system" {
			t.Error(path)
		}
		io.WriteString(w, `{
			"cpu":{"percent":0,"cores":16,"temperature":{"celsius":58.75}},
			"mem":{"percent":40,"ramPercent":93,"ramUsedGb":29.8,"ramTotalGb":32,"ramFreeGb":2.2,
			       "swapUsedGb":0,"swapTotalGb":8},
			"net":{"ip":"private"},
			"demoHistory":[[90,97]],
			"disks":[{"mountpoint":"/","freeGb":24},
			         {"mountpoint":"/home","freeGb":0,"dataHome":true,"device":"private"}]
		}`)
	})

	page := Resources(t.Context(), port, Query{Kind: "poll"})
	row := page.Rows
	if page.Error != "" || row.CPU != 0 || row.Threads != 16 ||
		row.Temperature == nil || *row.Temperature != 58.75 ||
		row.RAM == nil || *row.RAM != 93 || row.Free == nil || *row.Free != 2.2 ||
		row.DiskFree == nil || *row.DiskFree != 0 || row.Mountpoint != "/home" {
		t.Fatalf("Некорректный снимок %+v", page)
	}

	body, err := json.Marshal(page)
	if err != nil || strings.Contains(string(body), "private") || len(row.DemoHistory) > 0 ||
		!strings.Contains(string(body), `"swapUsedGb":0`) || !strings.Contains(string(body), `"ramPercent":93`) {
		t.Fatal(err, string(body))
	}
}

// Старый сервер может сообщить только общий процент и объём памяти.
// Отказ или неполный снимок не должен превращаться в данные примера.
func TestResourcesPartial(t *testing.T) {
	for _, tc := range []struct {
		name string
		body string
		fail string
		ram  *float64
	}{
		{"legacy", `{"cpu":{"percent":32},"mem":{"percent":78,"freeGb":2}}`, "", nil},
		{"physical", `{"cpu":{"percent":10},"mem":{"ramUsedGb":1,"ramTotalGb":3}}`, "", new(33.0)},
		{"zero", `{"cpu":{"percent":0},"mem":{"ramPercent":0,"ramFreeGb":-1}}`, "", new(0.0)},
		{"unavailable", `{"cpu":{"percent":0},"mem":{"ramPercent":102,"ramTotalGb":0}}`, "", nil},
		{"missing", `{"mem":{"ramPercent":93}}`, "invalid", nil},
		{"range", `{"cpu":{"percent":110}}`, "invalid", nil},
		{"malformed", `{"cpu":"wrong"}`, "invalid", nil},
		{"offline", "", "offline", nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
				if tc.body == "" {
					w.WriteHeader(http.StatusServiceUnavailable)
				} else {
					io.WriteString(w, tc.body)
				}
			})
			page := Resources(t.Context(), port, Query{Kind: "poll"})
			if page.Error != tc.fail || page.Rows.Free != nil || page.Rows.Temperature != nil {
				t.Fatal(page)
			}
			if !reflect.DeepEqual(tc.ram, page.Rows.RAM) {
				t.Fatal(page)
			}
		})
	}
}

// Пока сервер не определил диск данных, корневой раздел имеет приоритет
// перед любыми другими разделами с доступной ёмкостью.
func TestResourcesRootDisk(t *testing.T) {
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		io.WriteString(w, `{
			"cpu":{"percent":37},
			"disks":[{"mountpoint":"/other","freeGb":23},
			         {"mountpoint":"/","freeGb":12.5},
			         {"mountpoint":"/home","freeGb":-1,"dataHome":true}]
		}`)
	})
	page := Resources(t.Context(), port, Query{Kind: "poll"})
	row := page.Rows
	if page.Error != "" || row.Mountpoint != "/" || row.DiskFree == nil || *row.DiskFree != 12.5 {
		t.Fatal(page)
	}
}
