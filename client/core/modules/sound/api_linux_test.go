package sound

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"

	"grigdesk.local/tools/client/core/internal/audio"
	"grigdesk.local/tools/client/core/internal/testserver"
)

const takeID = "0123456789abcdef0123456789abcdef"

// Сценарий из чата допускает только уже проверенную пару. До подтверждения
// и при неподходящем типе клиент не отправляет файл или его адрес серверу.
func TestImport(t *testing.T) {
	allowed := func(id, file string) bool { return id == "demo" && file == "line.wav" }
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		id := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, takes), "/import")
		if r.Method != "POST" || !audio.ValidTake(id) || r.URL.Path != takes+id+"/import" ||
			r.URL.RawQuery != "" || r.Header.Get("Origin") != "http://"+r.Host {
			t.Error("Неверная команда импорта", r.Method, r.URL)
		}
		var payload Import
		if json.NewDecoder(r.Body).Decode(&payload) != nil ||
			!allowed(payload.ChatID, payload.File) || payload.Kind != "speech" {
			t.Error("Неожиданные данные", payload)
		}

		take := Take{
			ID: id, Kind: payload.Kind, Engine: "chat", Title: "Текст",
			Size: 64, DurationMS: 1, Peaks: make([]int, 160), CreatedAt: "2026-10-10T00:00:00.000Z",
		}
		json.NewEncoder(w).Encode(Page{Takes: []Take{take}, Selected: id})
	})
	query := Query{Kind: "import", Import: &Import{ChatID: "demo", File: "line.wav", Kind: "speech"}}
	if page := New(allowed)(t.Context(), port, query); page.Error != "" ||
		len(page.Takes) != 1 || page.Selected != page.Takes[0].ID {
		t.Fatal(page)
	}

	query.Import.ChatID = "other"
	if page := New(allowed)(t.Context(), port, query); page.Error != "invalid" {
		t.Fatal(page)
	}
}

// Неверный идентификатор или категория, отсутствующий флаг и синтез
// неподдерживаемым способом отбрасываются до обращения к транспорту.
func TestInvalidRequests(t *testing.T) {
	speech := Speech{Engine: "chat", Language: "ru", Voice: "v", Pace: "normal", Text: "Привет"}
	for _, query := range []Query{
		{Kind: "speak", Speech: &speech},
		{Kind: "save", ID: takeID},
		{Kind: "delete", ID: takeID + ".wav"},
		{Kind: "import", Import: &Import{Kind: "video"}},
		{Kind: "import"},
		{Kind: "play"},
	} {
		if method, _, _ := query.request(func(string, string) bool { return true }); method != "" {
			t.Errorf("Неверная команда %s дошла до транспорта", query.Kind)
		}
	}
	speech.Engine = "qwen-token"
	speech.Text = strings.Repeat("😀", 1001)
	if speech.valid() {
		t.Fatal("Превышен лимит UTF-16")
	}
}

// Вся библиотека проходит проверку, в том числе порядок выбора и масштаб
// пиков. Сбой отдельного каталога голосов не препятствует чтению списка.
func TestResponse(t *testing.T) {
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case base:
			io.WriteString(w, `{"takes":[]}`)
		case base + "/voices":
			io.WriteString(w, `{"profiles":[{"id":"qwen-token","ready":true,"maxChars":2000,
				"languages":["ru"],"voices":[]}],"preferred":"qwen-token"}`)
		default:
			t.Error("Лишний запрос", r.URL)
			w.WriteHeader(404)
		}
	})
	read := New(nil)
	if got := read(t.Context(), port, Query{Kind: "voices"}); got.Error != "invalid" {
		t.Fatal(got)
	}
	if got := read(t.Context(), port, Query{Kind: "list"}); got.Error != "" || got.Takes == nil {
		t.Fatal(got)
	}

	take := Take{
		ID: takeID, Kind: "effect", Engine: "chat", Title: "Сигнал",
		Size: 46, DurationMS: 1, Peaks: make([]int, 160), CreatedAt: "2026-10-10T00:00:00Z",
	}
	page := Page{Takes: []Take{take}, Selected: takeID}
	if !page.validTakes() {
		t.Fatal("Исправный дубль отклонён")
	}
	page.Selected = "missing"
	if page.validTakes() {
		t.Fatal("Выбрана отсутствующая запись")
	}
	page.Selected = ""
	take.Peaks[159] = 101
	if page.validTakes() {
		t.Fatal("Ошибочная амплитуда")
	}
}

// В плеер передаётся только целая копия WAV. Ошибка заголовка или типа
// не должна привести даже к частичной записи в выбранный файл.
func TestDownload(t *testing.T) {
	data := append([]byte("RIFF\x24\x00\x00\x00WAVE"), make([]byte, 32)...)
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" || r.URL.Path != takes+takeID+"/audio" {
			t.Error(r.URL)
		}
		w.Header().Set("Content-Type", "audio/wav")
		w.Write(data)
	})
	var out bytes.Buffer
	if reason := Download(t.Context(), port, takeID, &out); reason != "" || !bytes.Equal(out.Bytes(), data) {
		t.Fatal(reason, out.Len())
	}

	out.Reset()
	if reason := Download(t.Context(), port, takeID+"/extra", &out); reason != "invalid" {
		t.Fatal(reason)
	}
	for _, mime := range []string{"text/plain", "audio/wav"} {
		size := int64(len(data))
		if mime == "audio/wav" {
			size++
		}
		if result := audio.CopyWave(&out, mime, size, bytes.NewReader(data)); result != "invalid" || out.Len() > 0 {
			t.Fatal(result, out.Len())
		}
	}
	result := audio.CopyWave(&out, "audio/wav", 44, bytes.NewReader(data[:40]))
	if result != "incompleteDownload" {
		t.Fatal(result)
	}
}
