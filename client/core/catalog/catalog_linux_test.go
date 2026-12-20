//go:build linux && !android

package catalog

import (
	"io"
	"net/http"
	"testing"

	"grigdesk.local/tools/client/core/internal/testserver"
)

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
