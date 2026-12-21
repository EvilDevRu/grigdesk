//go:build linux && !android

package showcase

import (
	"bytes"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"

	"grigdesk.local/tools/client/core/internal/testserver"
)

const film = "ab1234567890cd12"
const job = "12cde34567890ab1"
const part = "scene-0123456789"
const data = `{"schemaVersion":2,"title":"Выбор даты","id":"` + film + `","revision":%d,
    "ref":{"kind":"sandbox","id":"12"},"target":{"status":"ready","scope":{"profile":"demo"}},
    "scenes":%s,"private":"secret"}`
const steps = `[{"id":"` + part + `","title":"Выбор","order":1,
    "actions":[{"kind":"click","targetId":"select"}],
    "narration":"Выберите дату","screenId":"trips","audioSource":{"kind":"tts"}}]`

func response(revision int, scenes string) string {
	return fmt.Sprintf(data, revision, scenes)
}

func setup() Query {
	return Query{Kind: "prepare", Form: &Form{
		Title: "Выбор даты", TaskID: "12", Note: "На троих", Target: &Ref{"sandbox", "12"},
		VoiceRef: "piper:irina", Pace: "slow",
	}}
}

// Сквозной путь от карточки к ролику. Отдельно проверяем, что разбор
// не может запустить запись, а сборка передаёт последнюю редакцию.
func TestPrepareAndBuild(t *testing.T) {
	var count atomic.Int32
	want := []string{
		"POST ", "PUT /" + film + "/source", "PUT /" + film + "/voice", "POST /" + film + "/analyze",
		"GET /" + film, "POST /" + film + "/build",
		"GET /builds/" + job, "GET /builds/" + job, "POST /builds/" + job + "/cancel",
	}
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		i := int(count.Add(1)) - 1
		if i >= len(want) || r.Method+" "+strings.TrimPrefix(r.URL.Path, base) != want[i] {
			t.Errorf("Лишний шаг %d %s %s", i, r.Method, r.URL.Path)
			w.WriteHeader(400)
			return
		}
		var body map[string]any
		if r.Method != "GET" {
			if r.Header.Get("Origin") != "http://"+r.Host || r.Header.Get("Content-Type") != "application/json" {
				t.Error("Нет сессионного Origin")
			}
			if json.NewDecoder(r.Body).Decode(&body) != nil {
				t.Error("Нет тела")
			}
		}
		switch i {
		case 0:
			if len(body) != 3 || body["kind"] != "sandbox" || body["id"] != "12" || body["title"] != "Выбор даты" {
				t.Error(body)
			}
			w.WriteHeader(201)
			io.WriteString(w, response(1, "[]"))
		case 1:
			source, ok := body["source"].(map[string]any)
			if !ok || source["taskId"] != "12" || source["note"] != "На троих" || body["expectedRevision"] != 1.0 {
				t.Error(body)
			}
			io.WriteString(w, response(2, "[]"))
		case 2:
			if body["voiceRef"] != "piper:irina" || body["pace"] != "slow" || body["expectedRevision"] != 2.0 {
				t.Error(body)
			}
			io.WriteString(w, response(3, "[]"))
		case 3, 4:
			io.WriteString(w, response(5, steps))
		default:
			if i == 5 {
				key, _ := body["requestId"].(string)
				if len(key) != 32 || body["revision"] != 5.0 {
					t.Error(body)
				}
				w.WriteHeader(202)
			}
			fmt.Fprintf(w, `{"run":{"id":"%s","projectId":"%s","sequence":%d,"state":"running"}}`, job, film, i)
		}
	})
	page := Handle(t.Context(), port, setup())
	if page.Error != "" || page.Project == nil || page.Project.Revision != 5 || count.Load() != 4 {
		t.Fatal(page)
	}
	raw, _ := json.Marshal(page)
	if strings.Contains(string(raw), "secret") {
		t.Fatal("Приватное поле в интерфейсе")
	}
	for _, check := range []struct {
		kind     string
		sequence int64
	}{{"build", 5}, {"poll", 6}, {"cancel", 8}} {
		q := Query{Kind: check.kind, ID: film, Revision: 5, RunID: job}
		result := Handle(t.Context(), port, q)
		if result.Error != "" || result.Run == nil || result.Run.Sequence != check.sequence {
			t.Fatal(result)
		}
	}
}

// Если источник успел записаться в другом окне, продолжаем с той же
// карточкой, сохраняя причину отказа. Повторный POST недопустим.
func TestPartialFailure(t *testing.T) {
	var count atomic.Int32
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		switch count.Add(1) {
		case 1:
			io.WriteString(w, response(1, "[]"))
		case 2:
			w.WriteHeader(409)
			io.WriteString(w, `{"error":"revision_conflict","message":"Другая редакция"}`)
		case 3:
			if r.Method != "GET" || r.URL.Path != base+"/"+film {
				t.Error(r.Method, r.URL.Path)
			}
			io.WriteString(w, response(4, "[]"))
		default:
			t.Error("Неожиданный повтор")
		}
	})
	p := Handle(t.Context(), port, setup())
	if p.Error != "filmConflict" || p.Message != "Другая редакция" || p.Project == nil ||
		p.Project.Revision != 4 || count.Load() != 3 {
		t.Fatal(p)
	}
}

// Потерянное согласие, другой владелец, смена темы и устаревшие правки
// останавливают работу до записи. Проверка не производит сетевых мутаций.
func TestGuard(t *testing.T) {
	for _, test := range []struct{ kind, body, reason string }{
		{"prepare", response(2, steps), "filmConfirmReplace"},
		{"prepare", response(3, steps), "filmConflict"},
		{"build", response(2, "[]"), "filmNeedScript"},
		{"build", strings.Replace(response(2, steps), film, job, 1), "invalid"},
		{"build", strings.Replace(response(2, steps), `"private"`, `"source":{"note":"Изменено"},"private"`, 1),
			"filmNeedScript"},
		{"build", strings.Replace(response(2, steps), part, "../invalid", 1), "invalid"},
	} {
		port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
			io.WriteString(w, test.body)
		})
		q := setup()
		q.Kind, q.ID, q.Revision = test.kind, film, 2
		if result := Handle(t.Context(), port, q); result.Error != test.reason {
			t.Error(test.reason, result)
		}
	}
}

// Редактор передаёт только текстовые поля. Новые команды интерфейса
// или пути не могут появиться из дополнительных полей входного объекта.
func TestSceneEdit(t *testing.T) {
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		var fields map[string]any
		if r.URL.Path != base+"/"+film+"/scenes/"+part || r.Method != "PUT" ||
			json.NewDecoder(r.Body).Decode(&fields) != nil || len(fields) != 5 ||
			fields["expectedRevision"] != 5.0 || fields["narration"] != "Места есть" ||
			fields["caption"] != "Места" || fields["subtitleText"] != "Осталось шесть мест" {
			t.Error(r.URL.Path, fields)
		}
		io.WriteString(w, response(6, steps))
	})
	q := Query{
		Kind:     "scene",
		ID:       film,
		Revision: 5,
		Edit:     &Edit{part, "Выбор", "Места есть", "Места", "Осталось шесть мест"},
	}
	p := Handle(t.Context(), port, q)
	if p.Error != "" || p.Project == nil || p.Project.Revision != 6 {
		t.Fatal(p)
	}
}

// Подставной сервер отдаёт запись больше предела JSON. Проверяем размер,
// тип, принадлежность файлу проекта, короткий ответ и недоверенный MIME.
func TestArtifacts(t *testing.T) {
	const id = "final-001122334455"
	const size = 9 << 20
	const srt = "subtitles-001122334455"
	var requested atomic.Int32
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		switch path {
		case base + "/" + film:
			raw := strings.TrimSuffix(response(2, steps), "}")
			fmt.Fprintf(w, `%s,"latestFinal":{"current":true,"video":{"id":"%s","kind":"final","byteSize":%d},
                "subtitles":{"id":"%s","kind":"subtitles","byteSize":3}}}`, raw, id, size, srt)
		case artifactPath(film, id):
			w.Header().Set("Content-Type", "video/mp4")
			w.Header().Set("Content-Length", fmt.Sprint(size))
			io.CopyN(w, strings.NewReader(strings.Repeat("x", size)), size)
		case artifactPath(film, srt):
			switch requested.Add(1) {
			case 1:
				w.Header().Set("Content-Type", "text/html")
			case 2:
				w.Header().Set("Content-Type", "application/x-subrip")
				io.WriteString(w, "!")
				return
			default:
				w.Header().Set("Content-Type", "application/x-subrip; charset=utf-8")
			}
			io.WriteString(w, "abc")
		default:
			t.Error(path)
		}
	})
	if reason := Download(t.Context(), port, film, id, "mp4", io.Discard); reason != "" {
		t.Fatal(reason)
	}
	for _, tc := range []struct{ id, want string }{
		{id, "expired"}, {"../" + srt, "invalid"}, {srt, "invalid"}, {srt, "invalid"}, {srt, ""},
	} {
		var buf bytes.Buffer
		got := Download(t.Context(), port, film, tc.id, "srt", &buf)
		if got != tc.want || got == "" && buf.String() != "abc" {
			t.Error(got, tc.want, buf.Len())
		}
	}
}

// Передаём миниатюру только для кадра из открытого проекта.
// Тот же запрос с другим корректным идентификатором не читает файл.
func TestFrames(t *testing.T) {
	const id = "frame-000000000001"
	var data bytes.Buffer
	if err := png.Encode(&data, image.NewGray(image.Rect(0, 0, 20, 10))); err != nil {
		t.Fatal(err)
	}
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		if path == base+"/"+film {
			content := fmt.Sprintf(`"frame":{"id":"%s","kind":"frame","byteSize":%d},"screenId"`, id, data.Len())
			io.WriteString(w, response(2, strings.Replace(steps, `"screenId"`, content, 1)))
			return
		}
		if path != artifactPath(film, id) {
			t.Error(path)
		}
		w.Header().Set("Content-Type", "image/png")
		w.Write(data.Bytes())
	})
	q := Query{Kind: "frame", ID: film, ArtifactID: id}
	if result := Handle(t.Context(), port, q); !strings.HasPrefix(result.Image, "data:image/png;base64,") {
		t.Fatal(result)
	}
	q.ArtifactID = "frame-000000000002"
	if result := Handle(t.Context(), port, q); result.Error != "expired" {
		t.Fatal(result)
	}
}

// Запрещённые запросы отбрасываются ещё до выбора транспорта.
// В примере действуют те же ограничения на источники, адреса и поля.
func TestRejectInvalidCommand(t *testing.T) {
	for _, q := range []Query{
		{Kind: "prepare", Form: &Form{Title: "A", Target: &Ref{"task", "1"}}},
		{Kind: "save", Form: &Form{Title: "A", TaskID: "ABC-1"}},
		{Kind: "save", Form: &Form{Title: "A", Target: &Ref{"project", "/tmp/demo"}}},
		{Kind: "save", Form: &Form{Title: "A", Note: strings.Repeat("🚲", 1001)}},
		{Kind: "save", Form: &Form{Title: "A", Pace: "rush"}},
		{Kind: "build", ID: film},
		{Kind: "open", ID: "../" + film},
		{Kind: "cancel", ID: film, RunID: "../" + job},
		{Kind: "frame", ID: film, ArtifactID: "final-000000000000"},
		{Kind: "unexpected"},
	} {
		if p := Handle(t.Context(), 0, q); p.Error != "invalid" {
			t.Error(q, p)
		}
	}
}
