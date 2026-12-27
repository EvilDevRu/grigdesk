//go:build linux && !android

package catalog

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/png"
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"

	"grigdesk.local/tools/client/core/internal/testserver"
)

// Быстрый ответ при холодном старте ещё не содержит моделей. Проверяем
// первое чтение без повторного запроса и без принудительного сброса кэша.
func TestLoadColdModels(t *testing.T) {
	var calls atomic.Int32
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		calls.Add(1)
		switch path {
		case "/api/providers":
			io.WriteString(w, `{"providers":[]}`)
		case "/api/providers?wait=1":
			io.WriteString(w, `{"showAllModels":true,"providers":[
				{"id":"atlas","available":true,"updateAvailable":true,"models":[{"id":"one","extra":true}]},
				{"id":"offline","available":false,"models":[{"id":"two"}]}
			]}`)
		default:
			t.Error("Лишний запрос при загрузке моделей", path)
			w.WriteHeader(http.StatusNotFound)
		}
	})

	page := Load(t.Context(), port, Query{Kind: "list"})
	models := page.Rows.Models
	if page.Error != "" || !page.Rows.ShowAllModels || len(models) != 1 ||
		models[0].Provider != "atlas" || models[0].ID != "one" || !models[0].ProviderUpdate || calls.Load() != 1 {
		t.Fatalf("Каталог при запуске: %+v, запросов: %d", page, calls.Load())
	}
}

// Шапке нужна одна цель на исполнителя, а не на модель. Чужие поля установки
// не должны попасть в ответ, даже если сервер прислал сведения об окружении.
func TestUpdateTargets(t *testing.T) {
	const cards = `{"providers":[
		{"id":"one","version":"1.0","latest":"1.1","available":true,"updateAvailable":true,
		 "models":[{"id":"a"},{"id":"b"}],"installation":{"canUpdate":true,"lifecycleProtocol":2,
		 "updateCommand":"HIDDEN","inventory":{"selectedId":"chosen","path":"HIDDEN"}}},
		{"id":"unknown","available":true,"updateAvailable":true,"models":[{"id":"a"}]},
		{"id":"disabled","available":true,"updateAvailable":true,"models":[{"id":"a"}],
		 "installation":{"canUpdate":false}},
		{"id":"current","available":true,"installation":{"canUpdate":true},"models":[{"id":"a"}]},
		{"id":"no-chat","name":"Beta","color":"#abcd01","installation":{"canUpdate":true},"updateAvailable":true,
		 "models":[{"id":"a","nonChat":true}]}
	]}`
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		if path != "/api/providers?wait=1" {
			t.Error(path)
		}
		io.WriteString(w, cards)
	})
	page := Load(t.Context(), port, Query{Kind: "list"})
	encoded, err := json.Marshal(page)
	if err != nil || bytes.Contains(encoded, []byte("HIDDEN")) || len(page.Rows.Updates) != 2 {
		t.Fatal("Недопустимый набор данных для быстрого обновления")
	}

	target := page.Rows.Updates[0]
	if target.ID != "one" || target.Version != "1.0" || target.Latest != "1.1" ||
		target.Installation.Protocol != 2 || target.Installation.Inventory.Selected != "chosen" {
		t.Fatal(target)
	}
	second := page.Rows.Updates[1]
	if second.ID != "no-chat" || second.Name != "Beta" || second.Color != "#abcd01" {
		t.Fatal(second)
	}
	for _, model := range page.Rows.Models {
		if model.Provider == second.ID {
			t.Fatal("Обновление не должно добавлять модель чата")
		}
	}
}

// Настоящий пустой каталог очищает список. При сетевой ошибке или ответе
// без поля providers окно должно получить ошибку и сохранить прошлые модели.
func TestLoadEmptyModels(t *testing.T) {
	for _, reply := range []struct {
		status int
		body   string
		want   string
	}{
		{http.StatusOK, `{"providers":[]}`, ""},
		{http.StatusOK, `{}`, "invalid"},
		{http.StatusServiceUnavailable, `{}`, "offline"},
	} {
		port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
			w.WriteHeader(reply.status)
			io.WriteString(w, reply.body)
		})

		page := Load(t.Context(), port, Query{Kind: "list"})
		if page.Error != reply.want || len(page.Rows.Models) != 0 {
			t.Errorf("Ответ %d %s, получили %+v", reply.status, reply.body, page)
		}
	}
}

// Цвет в строке чата принадлежит исполнителю. Одинаковая модель может
// встречаться у разных исполнителей, в том числе без заданного цвета.
func TestModelProviderColors(t *testing.T) {
	models := Models([]byte(`{"providers":[
		{"id":"a","name":"Agent","available":true,"color":"#10a37f","models":[{"id":"one"}]},
		{"id":"b","available":true,"models":[{"id":"one","providerColor":"#abcdef","providerName":"other","providerUpdate":true}]},
		{"id":"c","available":true,"color":false,"models":[{"id":"one"}]},
		{"id":"d","available":true,"color":"#zzzzzz","models":[{"id":"one"}]}
	]}`))
	if len(models) != 4 || models[0].ProviderColor != "#10a37f" || models[0].ProviderName != "Agent" {
		t.Fatal(models)
	}
	for _, model := range models[1:] {
		if model.ProviderUpdate || model.ProviderColor != "" || model.ProviderName != "" {
			t.Errorf("Неожиданное оформление у исполнителя %s", model.Provider)
		}
	}
}

// Формируем настоящий PNG, чтобы отдельно проверить ограничение геометрии
// и случай, когда у маленького изображения повреждены данные.
func testIcon(t *testing.T, width, height int) string {
	t.Helper()
	var data bytes.Buffer
	if err := png.Encode(&data, image.NewRGBA(image.Rect(0, 0, width, height))); err != nil {
		t.Fatal(err)
	}
	return "data:image/png;base64," + base64.StdEncoding.EncodeToString(data.Bytes())
}

// Испорченное поле не должно скрывать остальные проекты. Проверяем именно
// JSON для Qt, включая старый паспорт без иконки и её явное удаление.
func TestLoadProjectIcons(t *testing.T) {
	icon := testIcon(t, 64, 64)
	projects := []any{
		map[string]any{"id": "valid", "icon": icon},
		map[string]any{"id": "old"},
	}
	for _, invalid := range []any{
		nil, 42, "file:///missing", "https://example.test/icon.png",
		"data:image/svg+xml;base64,PHN2Zy8+", "data:image/png;base64,AAAA",
		icon[:len(icon)-8], icon + strings.Repeat("A", 32768),
		testIcon(t, 65, 1), testIcon(t, 1, 65),
	} {
		projects = append(projects, map[string]any{"id": "fallback", "icon": invalid})
	}
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		if path == "/api/projects" {
			json.NewEncoder(w).Encode(map[string]any{"projects": projects})
			return
		}
		io.WriteString(w, "{}")
	})

	page := Load(t.Context(), port, Query{Kind: "workspace"})
	if page.Error != "" || len(page.Rows.Projects) != len(projects) {
		t.Fatal("Каталог проектов не загрузился целиком")
	}
	for i, project := range page.Rows.Projects {
		raw, err := json.Marshal(project)
		if err != nil {
			t.Fatal(err)
		}
		var row map[string]any
		if err := json.Unmarshal(raw, &row); err != nil {
			t.Fatal(err)
		}
		value, present := row["icon"]
		if i == 0 && value != icon || i != 0 && present {
			t.Errorf("Неверная передача иконки в строке %d", i)
		}
	}
}

// Каталог принимает строковый и числовой номер от локального сервера.
// Номер длиннее точного диапазона float64 должен сохранить младшие цифры.
func TestLoadNumericTask(t *testing.T) {
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		switch path {
		case "/api/projects":
			io.WriteString(w, `{"projects":[]}`)
		case "/api/tasks":
			io.WriteString(w, `{"tasks":[{"task":1000000},{"task":1234567890123456789},
				{"task":"15"},{"task":1.5}]}`)
		default:
			t.Error("Неизвестный путь", path)
			w.WriteHeader(http.StatusNotFound)
		}
	})
	page := Load(t.Context(), port, Query{Kind: "workspace"})
	want := []string{"1000000", "1234567890123456789", "15"}
	if page.Error != "" || len(page.Rows.Tasks) != len(want) {
		t.Fatalf("Ожидались задачи %v, получены %+v", want, page)
	}
	for i, id := range want {
		if page.Rows.Tasks[i].ID != id {
			t.Errorf("Номер задачи: получено %q, ожидалось %q", page.Rows.Tasks[i].ID, id)
		}
	}
}
