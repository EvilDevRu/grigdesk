//go:build linux && !android

package board

import (
	"io"
	"net/http"
	"testing"

	"grigdesk.local/tools/client/core/internal/testserver"
)

// У пустой доски есть корректный пустой массив. Сбой протокола не должен
// отображаться как отсутствие задач или сменять источник на пример.
func TestBoard(t *testing.T) {
	for _, test := range []struct {
		body string
		want string
	}{
		{`{"tasks":[]}`, ""},
		{`{"tasks":[{"title":" ","statusLabel":""}]}`, "invalid"},
		{`{"tasks":null}`, "invalid"},
		{`{"tasks":[{"title":2}]}`, "invalid"},
		{`{"sandboxes":[]}`, "invalid"},
	} {
		port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
			if path != "/api/tracker/dashboard" {
				t.Error(path)
			}
			io.WriteString(w, test.body)
		})
		page := Load(t.Context(), port)
		if page.Error != test.want || len(page.Rows) != 0 || (test.want == "" && page.Rows == nil) {
			t.Fatal(test.body, page)
		}
	}
}
