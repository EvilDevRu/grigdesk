package docker

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"unicode/utf8"
)

const sampleID = "abc123abc123"

// Декодируем то же представление пакета, что получит мост Qt.
// Сбой при чтении должен указывать на строку проверяемого сценария.
func readPacket(t *testing.T, f *Feed) packet {
	t.Helper()
	var data packet
	if err := json.Unmarshal(f.Next(), &data); err != nil {
		t.Fatal(err)
	}
	return data
}

// Удаление не допускает произвольного пути или принуждения. Те же проверки
// до выбора транспорта действуют для локального примера и серверной панели.
func TestRejectInvalidQueries(t *testing.T) {
	for _, q := range []Query{
		{
			Kind:   "action",
			Target: "containers",
			ID:     "abc123abc123",
			Action: "stop",
		},
		{
			Kind:      "action",
			Target:    "containers",
			ID:        "abc123abc123",
			Action:    "exec",
			Confirmed: true,
		},
		{
			Kind:      "action",
			Target:    "projects",
			ID:        "atlas",
			Action:    "kill",
			Confirmed: true,
		},
		{
			Kind:      "action",
			Target:    "projects",
			ID:        "../../api",
			Action:    "stop",
			Confirmed: true,
		},
		{
			Kind:      "remove",
			Target:    "images",
			ID:        "../images",
			Confirmed: true,
		},
		{
			Kind:      "remove",
			Target:    "volumes",
			ID:        "data?force=1",
			Confirmed: true,
		},
		{
			Kind:      "remove",
			Target:    "volumes",
			ID:        "%2E",
			Confirmed: true,
		},
		{
			Kind:      "remove",
			Target:    "networks",
			ID:        "abc123abc123",
			Force:     true,
			Confirmed: true,
		},
		{
			Kind:   "remove",
			Target: "containers",
			ID:     "abc123abc123",
		},
		{
			Kind: "inspect",
			ID:   "not_a_hash",
		},
		{
			Kind:    "prune",
			Targets: []string{"volumes"},
		},
		{
			Kind:      "prune",
			Targets:   []string{"images", "images"},
			Confirmed: true,
		},
		{
			Kind:      "prune",
			Targets:   []string{"all"},
			Confirmed: true,
		},
		{
			Kind:      "prune",
			Targets:   []string{"buildCache"},
			AllImages: true,
			Confirmed: true,
		},
		{
			Kind:      "prune",
			Confirmed: true,
		},
	} {
		if result := Handle(context.Background(), 0, q); result.Error != "invalid" {
			t.Fatal("Принята команда", q, result)
		}
	}

	for _, query := range []string{
		`{"module":"docker","kind":"logs","id":"../../sessions"}`,
		`{"module":"docker","kind":"stats","interval":-1,"ids":["abc123abc123"]}`,
		`{"module":"docker","kind":"stats","interval":3,"ids":[]}`,
		`{"module":"docker","kind":"stats","interval":3,"ids":["abc123abc123","abc123abc123"]}`,
		`{"module":"docker","kind":"exec","id":"abc123abc123"}`,
		`{"module":"ssh","kind":"logs","id":"abc123abc123"}`,
	} {
		if Subscribe(0, []byte(query)) != nil {
			t.Fatal("Принята подписка", query)
		}
	}
	oversized, _ := json.Marshal(feedQuery{
		Module:   "docker",
		Kind:     "stats",
		IDs:      make([]string, 41),
		Interval: 3,
	})
	if Subscribe(0, oversized) != nil || Attach(0, "bad&shell=sh") != nil {
		t.Fatal("Ограничение до создания канала не сработало")
	}
}

// Продолжение строки не получает вымышленного времени. Разрез на границе
// лимита не должен повредить многобайтный символ следующего пакета.
func TestBoundedLogs(t *testing.T) {
	pending := make(fragments)
	long := strings.Repeat("x", maxLine-1) + "я"
	a := pending.append([]chunk{{"stdout", long}})
	b := pending.flush()
	if len(a.Lines) != 1 || len(b) != 1 || a.Lines[0].Text+b[0].Text != long || !utf8.ValidString(b[0].Text) {
		t.Fatal("Повреждён UTF-8")
	}
	row := parseLine("stderr", "\x1b[31mERROR\x1b[0m отказ\r")
	if row.At != 0 || row.Text != "отказ" || row.Level != "ERROR" {
		t.Fatal(row)
	}
	many := pending.append([]chunk{{"stdout", strings.Repeat("ok\n", maxLines*3)}})
	if len(many.Lines) != maxLines || pending.append([]chunk{{"stdin", ""}}).Error != "invalid" {
		t.Fatal("Некорректная обработка входного потока")
	}
}

// Пример повторяет связи между ресурсами и не мутирует выданный ранее
// список. Групповая команда обходит полный проект, независимо от фильтра.
func TestExampleInventory(t *testing.T) {
	e := newExample()
	page := e.handle(Query{Kind: "list"})
	original := page.Inventory
	if !original.valid() || len(original.Containers) != 12 || len(original.Images) != 28 {
		t.Fatal(page)
	}
	if e.handle(Query{
		Kind:   "remove",
		Target: "images",
		ID:     original.Images[0].ID,
	}).Error != "dockerConflict" {
		t.Fatal("Удалён используемый образ")
	}
	if e.handle(Query{
		Kind:    "prune",
		Targets: []string{"volumes"},
	}).Error != "dockerForbidden" {
		t.Fatal("Удаление томов должно быть выключено")
	}
	stopped := e.handle(Query{
		Kind:   "action",
		Target: "projects",
		ID:     "atlas",
		Action: "stop",
	})
	if len(stopped.Results) != 6 || original.Containers[0].State != "running" ||
		e.usage().Containers.Stopped != 7 {
		t.Fatal("Неполная группа или изменён исходный срез", stopped)
	}
	report := e.handle(Query{
		Kind:    "prune",
		Targets: []string{"containers", "images", "networks", "buildCache"},
	}).Report
	after := e.handle(Query{Kind: "list"}).Inventory
	if report["containers"].Removed != 7 || report["images"].Removed != 2 ||
		report["networks"].Removed != 1 || after.Volumes[0].InUse || !after.valid() || !e.usage().valid() {
		t.Fatal(report, after)
	}
}

// Значение 0 допустимо, пропуск или отрицательное число не образуют
// полноценной точки. Все контейнеры теста входят в текущую подписку.
func TestIncompleteSamples(t *testing.T) {
	var data frame
	err := json.Unmarshal([]byte(`{
        "t":"stats",
        "at":"2026-03-05T05:10:22.000Z",
        "items":{
            "abc123abc001":{"cpuPercent":0,"memoryUsed":0},
            "abc123abc002":{"memoryUsed":32},
            "abc123abc003":{"cpuPercent":10,"memoryUsed":null},
            "abc123abc004":{"cpuPercent":-1,"memoryUsed":21},
            "abc123abc005":null
        }
    }`), &data)
	if err != nil {
		t.Fatal(err)
	}
	var f Feed
	for id := range data.Items {
		f.query.IDs = append(f.query.IDs, id)
	}

	result := f.stats(data)
	if len(result.Samples) != 1 {
		t.Fatal(result)
	}
	items := result.Samples[0].Items
	if _, ok := items["abc123abc001"]; !ok || len(items) != 1 {
		t.Fatal(items)
	}
}
