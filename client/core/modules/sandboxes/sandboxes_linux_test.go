//go:build linux && !android

package sandboxes

import (
	"io"
	"net/http"
	"slices"
	"testing"

	"grigdesk.local/tools/client/core/internal/testserver"
)

// Совпадающие номера стендов разных профилей сохраняются. У строки без
// профиля нет идентичности, её нельзя выдать за стенд выбранного проекта.
func TestSandboxes(t *testing.T) {
	for _, test := range []struct {
		body string
		want []Stand
	}{
		{`{"sandboxes":[]}`, []Stand{}},
		{
			`{"sandboxes":[{"task":"9","profile":"a"},{"task":"9","profile":"b"}]}`,
			[]Stand{{Task: "9", Profile: "a"}, {Task: "9", Profile: "b"}},
		},
		{`{"sandboxes":[{"task":"9"}]}`, nil},
		{`{"sandboxes":[{"profile":"a","task":" "}]}`, nil},
		{`{"tasks":[]}`, nil},
	} {
		port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
			if path != "/api/sandboxes" {
				t.Error(path)
			}
			io.WriteString(w, test.body)
		})
		page := Load(t.Context(), port)
		if test.want == nil {
			if page.Error != "invalid" || page.Rows != nil {
				t.Fatal(test.body, page)
			}
		} else if page.Error != "" || page.Rows == nil || !slices.Equal(page.Rows, test.want) {
			t.Fatal(test.body, page)
		}
	}
}
