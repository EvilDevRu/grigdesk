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
	"testing"

	"grigdesk.local/tools/client/core/internal/testserver"
)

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

	page := Load(t.Context(), port)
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
		case "/api/providers":
			io.WriteString(w, `{"providers":[]}`)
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
	page := Load(t.Context(), port)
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
