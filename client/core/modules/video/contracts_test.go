package video

import (
	"strings"
	"testing"
)

// Отклоняем произвольные пути и перепутанные номера до попытки входа.
// Доступ к внешней сети для этой проверки не требуется.
func TestInvalidRequests(t *testing.T) {
	for _, query := range []Query{
		{Kind: "upload"},
		{
			Kind:  "status",
			JobID: "../another",
		},
		{
			Kind:   "plan",
			JobIDs: []string{"a", "a"},
		},
		{
			Kind:   "plan",
			JobIDs: []string{"a"},
			Hint:   strings.Repeat("я", 2001),
		},
		{
			Kind:   "plan",
			JobIDs: make([]string, 13),
		},
		{
			Kind:   "clip",
			Window: 15,
		},
		{
			Kind:   "clip",
			JobIDs: []string{"a"},
			Window: 61,
		},
		{
			Kind:   "clip",
			JobIDs: []string{"a"},
			At:     -1,
			Window: 15,
		},
		{
			Kind: "frame",
			Name: "0123456789abcdef/../etc",
		},
	} {
		if page := Handle(t.Context(), 1, query); page.Error != "invalid" {
			t.Fatal(query.Kind, page)
		}
	}
}

// Пример использует те же декодеры, что и настоящая встреча. Каждая
// отметка должна вести именно к реплике, на которую ссылается задача.
func TestDemoTimeline(t *testing.T) {
	var starts []float64
	var offset float64
	for _, id := range exampleIDs {
		result := example(Query{
			Kind:  "status",
			JobID: id,
		})
		if result.Error != "" || result.Duration <= 0 {
			t.Fatal(result.Error, id)
		}
		for _, row := range result.Segments {
			if row.End > result.Duration || row.Text == "" {
				t.Fatal(id, row)
			}
			starts = append(starts, offset+row.Start)
		}
		offset += result.Duration
	}

	result := example(Query{
		Kind:   "plan",
		JobIDs: exampleIDs,
	})
	if result.Error != "" || len(result.Tasks) != 3 {
		t.Fatal(result.Error, len(result.Tasks))
	}
	for _, task := range result.Tasks {
		i := task.Segments[0] - 1
		if i >= len(starts) || task.At == nil || *task.At != starts[i] {
			t.Fatal(task.Title)
		}
	}
}

// Проверяем потерю хвостовой тишины, прогресс и пустой ответ.
// Отсутствие кадров у аудиозаписи не должно отменять результат разбора.
func TestContracts(t *testing.T) {
	partial := status([]byte(`{"status":"running","progress":{"done":20,"total":80}}`))
	if partial.Progress == nil || partial.Progress.Done != 20 || partial.Progress.Total != 80 {
		t.Fatal(partial)
	}
	silent := status([]byte(`{"status":"done","result":{"duration":7,"transcript":{"segments":[]}}}`))
	if silent.Error != "" || silent.Duration != 7 {
		t.Fatal(silent)
	}
	noLength := status([]byte(`{"status":"done","result":{"transcript":{"segments":[
		{"start":4.3,"end":8.4,"text":"Конец"}]}}}`))
	if noLength.Duration != 8.4 {
		t.Fatal(noLength)
	}
	if cut([]byte(`{"clip":null}`)).Error != "" {
		t.Fatal("Пустой фрагмент должен быть допустим")
	}
	for _, bad := range []Page{
		status([]byte(`{"status":"done","result":{}}`)),
		status([]byte(`{"status":"done","result":{"transcript":{"segments":[{}]}}}`)),
		status([]byte(`{"status":"done","result":{"transcript":{"segments":[
			{"start":0,"end":null,"text":"Потерян конец"}]}}}`)),
		status([]byte(`{"status":"failed","error":"/private/path"}`)),
		status([]byte(`{"status":"other"}`)),
		plan([]byte(`{"ok":true,"count":1,"tasks":[
			{"title":"t","segments":[1],"frame":{"name":"file:///x"}}]}`)),
		plan([]byte(`{"ok":true,"count":2,"tasks":[{"title":"t","segments":[1,1]}]}`)),
		plan([]byte(`{"ok":true,"count":2,"tasks":[{"title":"t","segments":[]} ]}`)),
		plan([]byte(`{"ok":true,"count":1,"tasks":[{"title":"t","segments":[2]}]}`)),
		cut([]byte(`{"clip":{"name":"../foo","from":0,"to":15}}`)),
		cut([]byte(`{}`)),
	} {
		if bad.Error == "" {
			t.Fatal(bad)
		}
	}
}
