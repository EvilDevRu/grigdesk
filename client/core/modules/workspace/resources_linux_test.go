//go:build linux && !android

package workspace

import (
	"encoding/json"
	"io"
	"net/http"
	"reflect"
	"slices"
	"strings"
	"testing"

	"grigdesk.local/tools/client/core/internal/testserver"
)

// gb разворачивает необязательный объём. Отсутствующее значение отличается
// от нуля sentinel-значением, которое адаптер отбрасывает как некорректное.
func gb(value *float64) float64 {
	if value == nil {
		return -1
	}
	return *value
}

// points перечисляет порядок разделов результата по точкам монтирования.
func points(rows []partition) []string {
	names := make([]string, 0, len(rows))
	for _, row := range rows {
		names = append(names, row.Mountpoint)
	}
	return names
}

func drive(mount string, free float64, dataHome bool) disk {
	return disk{Mountpoint: mount, FreeGB: new(free), DataHome: dataHome}
}

// Окну нужны физическая память и все разделы в порядке приоритета: диск данных,
// корневой, затем по свободному месту. В JSON остаются только разрешённые поля:
// сетевые параметры, имена устройств и идентификаторы сервера не передаются.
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
			"disks":[{"mountpoint":"/","freeGb":24,"totalGb":100,"usedGb":70,"percent":70,"device":"private"},
			         {"mountpoint":"/home","freeGb":0,"dataHome":true,"device":"private","id":"sys-private"}]
		}`)
	})

	page := Resources(t.Context(), port, Query{Kind: "poll"})
	row := page.Rows
	if page.Error != "" || row.CPU != 0 || row.Threads != 16 ||
		row.Temperature == nil || *row.Temperature != 58.75 ||
		row.RAM == nil || *row.RAM != 93 || row.Free == nil || *row.Free != 2.2 {
		t.Fatalf("Некорректный снимок %+v", page)
	}

	if len(row.Disks) != 2 {
		t.Fatalf("Ожидались два раздела, получено %+v", row.Disks)
	}
	home, root := row.Disks[0], row.Disks[1]
	if home.Mountpoint != "/home" || !home.DataHome || gb(home.FreeGB) != 0 || gb(home.TotalGB) != -1 ||
		gb(home.UsedGB) != -1 || gb(home.Percent) != -1 || root.Mountpoint != "/" || root.DataHome ||
		gb(root.FreeGB) != 24 || gb(root.TotalGB) != 100 || gb(root.UsedGB) != 70 || gb(root.Percent) != 70 {
		t.Fatalf("Некорректные разделы %+v", row.Disks)
	}

	body, err := json.Marshal(page)
	if err != nil || strings.Contains(string(body), "private") || strings.Contains(string(body), "sys-") ||
		len(row.DemoHistory) > 0 || !strings.Contains(string(body), `"swapUsedGb":0`) ||
		!strings.Contains(string(body), `"ramPercent":93`) {
		t.Fatal(err, string(body))
	}

	var payload struct {
		Rows struct {
			Disks []map[string]json.RawMessage `json:"disks"`
		} `json:"rows"`
	}
	if err := json.Unmarshal(body, &payload); err != nil || len(payload.Rows.Disks) != 2 {
		t.Fatal(err, string(body))
	}
	for _, disk := range payload.Rows.Disks {
		for key := range disk {
			if !slices.Contains([]string{"mountpoint", "totalGb", "usedGb", "freeGb", "percent", "dataHome"}, key) {
				t.Errorf("Лишнее поле %s в разделе для окна", key)
			}
		}
	}
}

// Старый сервер может сообщить только общий процент и объём памяти.
// Отказ или неполный снимок не должен превращаться в данные примера,
// а отсутствующий список разделов — в пустой ключ ответа.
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
		{"disks", `{"cpu":{"percent":12},"disks":"wrong"}`, "invalid", nil},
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
			if len(page.Rows.Disks) != 0 {
				t.Fatal(page.Rows.Disks)
			}
			if body, err := json.Marshal(page); err != nil || strings.Contains(string(body), "disks") {
				t.Fatal(err, string(body))
			}
		})
	}
}

// Диск данных с некорректным объёмом не показывается, поэтому корневой раздел
// идёт первым, за ним — остальные по возрастанию свободного места.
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
	if page.Error != "" || len(row.Disks) != 2 || row.Disks[0].Mountpoint != "/" ||
		gb(row.Disks[0].FreeGB) != 12.5 || row.Disks[1].Mountpoint != "/other" {
		t.Fatal(page)
	}
}

// Сортировка не зависит от порядка сервера и не хардкодит пути конкретной
// машины: проверяем от одного до шести разделов, совпадение диска данных
// с корнем, равное свободное место, нулевые, неполные и некорректные данные.
func TestPartitions(t *testing.T) {
	long := "/run/media/user/" + strings.Repeat("very-long-segment/", 8) + "mount"
	home := drive("/srv/grigdesk", 15.2, true)
	home.TotalGB, home.UsedGB, home.Percent = new(429.5), new(414.3), new(96.5)

	for _, tc := range []struct {
		name  string
		disks []disk
		want  []string
	}{
		{name: "none", disks: nil, want: []string{}},
		{name: "single", disks: []disk{drive("/", 148, true)}, want: []string{"/"}},
		{
			name:  "three",
			disks: []disk{drive("/var/lib/docker", 20, false), drive("/", 5, false), home},
			want:  []string{"/srv/grigdesk", "/", "/var/lib/docker"},
		},
		{
			name: "five",
			disks: []disk{drive("/c", 50, false), drive("/e", 7, false), drive("/d", 500, false),
				drive("/", 12, false), drive("/b", 50, false), home},
			want: []string{"/srv/grigdesk", "/", "/e", "/b", "/c", "/d"},
		},
		{
			name:  "dataHomeRoot",
			disks: []disk{drive("/home", 400, false), drive("/", 15, true)},
			want:  []string{"/", "/home"},
		},
		{
			name:  "noDataHome",
			disks: []disk{drive("/home", 400, false), drive("/", 15, false), drive("/data", 15, false)},
			want:  []string{"/", "/data", "/home"},
		},
		{
			name:  "ties",
			disks: []disk{drive("/z", 30, false), drive("/a", 30, false), drive("/m", 30, false)},
			want:  []string{"/a", "/m", "/z"},
		},
		{
			name:  "zeroFree",
			disks: []disk{drive("/a", 1, false), drive("/zero", 0, false)},
			want:  []string{"/zero", "/a"},
		},
		{
			name: "invalid",
			disks: []disk{drive("", 9, false), {Mountpoint: "/nil"}, drive("/negative", -0.5, true),
				drive("/ok", 9, false)},
			want: []string{"/ok"},
		},
		{
			name:  "long",
			disks: []disk{drive(long, 200, false), drive("/", 1, false)},
			want:  []string{"/", long},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := points(partitions(tc.disks)); !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("Получено %v, ожидалось %v", got, tc.want)
			}
		})
	}

	// Нулевое свободное место остаётся значением, а не отсутствием. Флаг данных
	// и необязательные объёмы передаются без вычисления занятого места.
	root := partitions([]disk{drive("/home", 400, false), drive("/", 15, true)})
	zero := partitions([]disk{drive("/a", 1, false), drive("/zero", 0, false)})
	if len(root) != 2 || !root[0].DataHome || root[1].DataHome || gb(root[0].FreeGB) != 15 ||
		len(zero) != 2 || gb(zero[0].FreeGB) != 0 {
		t.Fatalf("Некорректная передача флага и нуля %+v %+v", root, zero)
	}

	rows := partitions([]disk{home, {Mountpoint: "/legacy", FreeGB: new(3.0), TotalGB: new(-1.0),
		UsedGB: new(2.0), Percent: new(-4.0)}})
	if len(rows) != 2 {
		t.Fatalf("Ожидались два раздела, получено %+v", rows)
	}
	data, legacy := rows[0], rows[1]
	if gb(data.TotalGB) != 429.5 || gb(data.UsedGB) != 414.3 || gb(data.Percent) != 96.5 || !data.DataHome ||
		legacy.DataHome || gb(legacy.TotalGB) != -1 || gb(legacy.UsedGB) != 2 || gb(legacy.Percent) != -1 ||
		gb(legacy.FreeGB) != 3 {
		t.Fatalf("Некорректная передача объёмов %+v", rows)
	}
}
