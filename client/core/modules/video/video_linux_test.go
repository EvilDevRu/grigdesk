//go:build linux && !android

package video

import (
	"bytes"
	"encoding/json"
	"fmt"
	"image"
	"image/jpeg"
	"io"
	"net/http"
	"reflect"
	"strings"
	"testing"

	"grigdesk.local/tools/client/core/internal/testserver"
)

// В тесте передаём больше восьми МиБ. Ограничение на распакованный ответ
// сервера не должно превращаться в ограничение размера исходной записи.
func TestUploadStreamsOnePart(t *testing.T) {
	const size = 9 << 20
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || r.URL.Path != "/api/media/upload" || r.Header.Get("Origin") == "" {
			t.Errorf("Неожиданный запрос %s %s", r.Method, r.URL.Path)
			return
		}
		parts, err := r.MultipartReader()
		if err != nil {
			t.Error(err)
			return
		}
		part, err := parts.NextPart()
		if err != nil || part.FormName() != "file" || part.FileName() != "Запись 1.mp4" {
			t.Error("Потеряно имя файла", err)
			return
		}
		if n, err := io.Copy(io.Discard, part); n != size || err != nil {
			t.Errorf("Передано %d байт, ошибка %v", n, err)
		}
		if _, err := parts.NextPart(); err != io.EOF {
			t.Error("Лишняя часть", err)
		}
		fmt.Fprint(w, `{"jobId":"part-1","path":"/private/input.mp4"}`)
	})

	body := io.MultiReader(io.LimitReader(zero{}, size), strings.NewReader("лишнее"))
	page := Upload(t.Context(), port, "Запись 1.mp4", body, size)
	if page.JobID != "part-1" || page.Error != "" {
		t.Fatal(page)
	}
}

// Генератор не хранит данные в памяти. Заодно проверяем, что считывание
// контролируется размером выбранного файла, а не EOF источника.
type zero struct{}

func (zero) Read(p []byte) (int, error) {
	clear(p)
	return len(p), nil
}

// Удаление конца файла не должно дать нормальный EOF перед закрывающей
// частью multipart. До сети проверяем границы и вредоносные имена файлов.
func TestTruncatedOrUnsafeFile(t *testing.T) {
	stream := &recording{
		file: strings.NewReader("short"),
		left: 18,
	}
	if _, err := io.Copy(io.Discard, stream); err != io.ErrUnexpectedEOF {
		t.Fatal(err)
	}
	for _, name := range []string{"", "folder/video.mp4", "x\r\nname", "a\\b", "\x00"} {
		if page := Upload(t.Context(), 1, name, zero{}, 1); page.Error != "badFile" {
			t.Fatal(name, page)
		}
	}
	if page := Upload(t.Context(), 1, "big.mp4", zero{}, (3<<30)+1); page.Error != "videoLarge" {
		t.Fatal(page)
	}
}

// Проверяем общий контракт состояния, модели и фрагмента на настоящей
// сессии. В запросах нет текста расшифровки, имени или пути к оригиналу.
func TestMeetingEndpoints(t *testing.T) {
	const run = "0123456789abcdef"
	const still = run + "/p1-00042s.jpg"
	const movie = run + "/p1-00027-030s.mp4"
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/plugins":
			fmt.Fprint(w, `{"plugins":[{"id":"video","enabled":true,"values":{
				"triageModel":{"provider":"test","model":"small"},"unrelated":"secret"}}]}`)
		case "/api/media/ingest/part-1":
			fmt.Fprint(w, `{"status":"done","result":{"duration":73.5,"transcript":{
				"segments":[{"start":12.3,"end":23,"text":"Встреча"}]}}}`)
		case "/api/media/plan-tasks":
			expectPayload(t, r, `{"jobIds":["part-1","part-2"],"hint":"только решения"}`)
			fmt.Fprintf(w, `{"ok":true,"count":3,"truncated":true,"model":"test/small","tasks":[{
				"title":"Проверить цену","at":116,"segments":[2],"description":"Стоимость тура",
				"confidence":0.86,"frame":{"name":"%s","at":116}}]}`, still)
		case "/api/media/clip":
			expectPayload(t, r, `{"jobIds":["part-1","part-2"],"at":116,"window":15}`)
			fmt.Fprintf(w, `{"clip":{"name":"%s","from":101,"at":116,"to":131,"bytes":42}}`, movie)
		case "/api/media/frame/" + still:
			if err := jpeg.Encode(w, image.NewGray(image.Rect(0, 0, 32, 24)), nil); err != nil {
				t.Error(err)
			}
		default:
			t.Error("Лишний запрос", r.URL)
		}
	})
	call := func(q Query) Page {
		t.Helper()
		reply := Handle(t.Context(), port, q)
		if reply.Error != "" {
			t.Fatal(q.Kind, reply.Error)
		}
		return reply
	}
	if got := call(Query{Kind: "settings"}); got.Model != "test/small" {
		t.Fatal(got)
	}
	got := call(Query{
		Kind:  "status",
		JobID: "part-1",
	})
	if got.Duration != 73.5 || len(got.Segments) != 1 || got.Segments[0].Start != 12.3 {
		t.Fatal(got)
	}
	ids := []string{"part-1", "part-2"}
	got = call(Query{
		Kind:   "plan",
		JobIDs: ids,
		Hint:   "только решения",
	})
	if !got.Truncated || len(got.Tasks) != 1 || got.Tasks[0].Frame == nil || got.Tasks[0].Frame.Name != still {
		t.Fatal(got)
	}
	got = call(Query{
		Kind:   "clip",
		JobIDs: ids,
		At:     116,
		Window: 15,
	})
	if got.Clip == nil || got.Clip.Name != movie || got.Clip.To != 131 {
		t.Fatal(got)
	}
	if got = call(Query{
		Kind: "frame",
		Name: still,
	}); !strings.HasPrefix(got.Image, "data:image/jpeg;base64,") {
		t.Fatal(got)
	}
}

// Сравниваем разобранный JSON, чтобы проверка не зависела от порядка полей.
// Перечень полей при этом точный, включая отсутствие внутренних данных.
func expectPayload(t *testing.T, r *http.Request, expected string) {
	t.Helper()
	var got, want any
	if r.Method != "POST" || r.Header.Get("Content-Type") != "application/json" ||
		json.NewDecoder(r.Body).Decode(&got) != nil || json.Unmarshal([]byte(expected), &want) != nil ||
		!reflect.DeepEqual(got, want) {
		t.Errorf("Тело %v, ожидалось %s", got, expected)
	}
}

// Машинный отказ модели не превращаем в сообщение о потере подключения.
// Пользовательские данные и диагностические строки не уходят в интерфейс.
func TestModelFailure(t *testing.T) {
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(502)
		fmt.Fprint(w, `{"error":"bad_plan","message":"secret"}`)
	})
	page := Handle(t.Context(), port, Query{
		Kind:   "plan",
		JobIDs: []string{"id"},
	})
	raw, _ := json.Marshal(page)
	if page.Error != "videoBadPlan" || bytes.Contains(raw, []byte("secret")) {
		t.Fatal(string(raw))
	}
}
