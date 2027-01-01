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
	"time"

	"grigdesk.local/tools/client/core/internal/testserver"
)

// Быстрый ответ при холодном старте ещё не содержит моделей. Проверяем
// первое чтение без повторного запроса и без принудительного сброса кэша.
func TestLoadColdModels(t *testing.T) {
	if Timeout(Query{Kind: "list"}) != 5*time.Minute || Timeout(Query{Kind: "workspace"}) != 15*time.Second {
		t.Fatal("Проверку исполнителей ждёт только запрос моделей")
	}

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

// Предварительное чтение нового чата не должно заменять стартовый снимок.
// Даже у прежнего сервера берём только указанного исполнителя.
func TestChatModelsBeforeFullCatalog(t *testing.T) {
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		if path != "/api/providers?wait=1&chatProvider=chosen" && path != "/api/providers?wait=1&chatStart=1" {
			t.Error("Неверный запрос", path)
		}
		io.WriteString(w, `{"showAllModels":true,"providers":[
			{"id":"other","available":true,"models":[{"id":"one"}]},
			{"id":"chosen","available":true,"models":[{"id":"two"},{"id":"hidden","hidden":true}]}
		]}`)
	})
	openPreview(t, t.TempDir(), port)
	query := Query{Kind: "chatModels", Provider: "chosen"}
	page := Load(t.Context(), port, query)
	if page.Error != "" || !page.Rows.ShowAllModels || len(page.Rows.Models) != 1 ||
		page.Rows.Models[0].ID != "two" || previewPacket(port) != nil ||
		Timeout(query) != Timeout(Query{Kind: "list"}) {
		t.Fatal("Неверная выборка для создания чата", page)
	}
	query.Provider = ""
	auto := Load(t.Context(), port, query)
	if auto.Error != "" || len(auto.Rows.Models) != 2 || auto.Rows.Models[0].ID != "one" ||
		previewPacket(port) != nil {
		t.Fatal("Потерян порядок моделей при автоматическом выборе", auto)
	}
	query.Provider = " "
	if Load(t.Context(), port, query).Error != "invalid" {
		t.Fatal("Запрос с неверным исполнителем должен быть отклонён")
	}
}

// Шапка остаётся доступной при сбое обнаружения моделей и до входа в CLI.
// Наличие знака у API-сервиса не должно включать команды или модели чата.
func TestTopbarProviders(t *testing.T) {
	const cards = `{"providers":[
		{"id":"claude","installed":false,"models":[{"id":"old"}]},
		{"id":"codex","available":true,"models":[{"id":"one"},{"id":"two"}]},
		{"id":"kimi","installed":true,"available":false,"updateAvailable":true},
		{"id":"deepseek","available":true,"models":[]},
		{"id":"glm","available":true,"models":[{"id":"other","hidden":true}]},
		{"id":"qwen","name":"Qwen","type":"universal","installed":true,"available":false,
		 "color":"#6153d9","models":[{"id":"cached"}],"commands":[{"cmd":"/test","run":"prompt"}]},
		{"id":"tripo","type":" 3d ","available":true,"chatEnabled":false,"authLabel":"HIDDEN"},
		{"id":"studio","type":"3d","available":false,"installed":true},
		{"id":"setup","type":"unknown","available":true,"chatEnabled":false},
		{"id":"other","type":"3d","available":true,"models":[{"id":"invalid"}],
		 "commands":[{"cmd":"/test","run":"prompt"}]},
		{"id":"qwen","installed":true},
		{"id":"","available":true}
	]}`
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		io.WriteString(w, cards)
	})
	page := Load(t.Context(), port, Query{Kind: "list"})
	rows := page.Rows
	encoded, err := json.Marshal(rows)
	if err != nil || page.Error != "" || bytes.Contains(encoded, []byte("HIDDEN")) {
		t.Fatal("Недопустимый ответ каталога", page.Error, err)
	}

	var ids []string
	for _, mark := range rows.Topbar {
		ids = append(ids, mark.ID)
	}
	if strings.Join(ids, ",") != "codex,kimi,deepseek,glm,qwen,tripo,other" {
		t.Fatal(ids)
	}
	if rows.Topbar[1].Name != "kimi" || !rows.Topbar[1].UpdateAvailable ||
		rows.Topbar[4].Name != "Qwen" || rows.Topbar[4].Color != "#6153d9" {
		t.Fatal(rows.Topbar)
	}
	if len(rows.Models) != 2 || len(rows.Commands) != 0 {
		t.Fatal("Лишние модели или команды чата", rows)
	}
}

// Команды могут меняться независимо от моделей. Ошибка отдельного пункта
// не должна скрывать исполнителя или передавать путь к файлу в окно.
func TestExecutorCommands(t *testing.T) {
	const cards = `{"providers":[
		{"id":"one","available":true,"models":[{"id":"a"},{"id":"b"}],"commands":[
			{"cmd":"/plan","desc":"План","run":"prompt","args":true,"userMessage":true},
			{"cmd":"$Review","run":"prompt","path":"HIDDEN"},
			{"cmd":"/test","run":"none","hint":"Только в CLI"},
			{"cmd":"/bad/path","run":"prompt"},{"cmd":"/bad","run":"other"},null
		]},
		{"id":"two","available":false,"commands":[{"cmd":"/status","run":"prompt"}]},
		{"id":"three","available":true,"commands":"wrong"}
	]}`
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		io.WriteString(w, cards)
	})
	page := Load(t.Context(), port, Query{Kind: "list"})
	commands := page.Rows.Commands["one"]
	encoded, err := json.Marshal(page)
	if err != nil || page.Error != "" || len(page.Rows.Models) != 2 || len(page.Rows.Commands) != 1 ||
		len(commands) != 3 || !commands[0].Args || !commands[0].UserMessage || commands[1].Cmd != "$Review" ||
		commands[2].Hint != "Только в CLI" || bytes.Contains(encoded, []byte("HIDDEN")) {
		t.Fatal(page, err)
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
