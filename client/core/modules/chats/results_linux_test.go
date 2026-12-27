//go:build linux && !android

package chats

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"

	"grigdesk.local/tools/client/core/internal/testserver"
)

// Результаты читают метаданные без содержимого, текст — только по явному
// запросу, а скачивание передаёт документ через API документов и бинарный
// поток без локального пути назначения на сервере.
func TestResultMetaContentAndDownload(t *testing.T) {
	const docPath = "/run/Мой файл.md"
	const pdfPath = "/run/отчёт.pdf"
	const webmPath = "/run/ролик.webm"
	var contentReads atomic.Int32
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/documents/resolve":
			var body struct{ Path, Scope string }
			if r.Method != "POST" || json.NewDecoder(r.Body).Decode(&body) != nil ||
				body.Path != docPath || body.Scope != "chat:c1" {
				t.Error("Неверный resolve документа", r.Method, body)
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			io.WriteString(w, `{"ref":{"source":"chat:c1:0","path":"Мой файл.md"},
				"name":"Мой файл.md","format":"markdown","size":15,
				"source":{"id":"chat:c1:0","label":"run"}}`)
		case "/api/documents/file":
			contentReads.Add(1)
			query, _ := url.ParseQuery(r.URL.RawQuery)
			if r.Method != "GET" || query.Get("source") != "chat:c1:0" ||
				query.Get("path") != "Мой файл.md" {
				t.Error("Неверная ссылка на документ", r.URL.RawQuery)
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			io.WriteString(w, `{"name":"Мой файл.md","format":"markdown","size":15,
				"content":"# Привет\n"}`)
		case "/api/chat/c1/results/meta":
			var body struct{ Paths []string }
			if r.Method != "POST" || json.NewDecoder(r.Body).Decode(&body) != nil {
				t.Error("Неверный meta запрос", r.Method)
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			files := make([]string, 0, len(body.Paths))
			for _, value := range body.Paths {
				if value == pdfPath {
					files = append(files,
						`{"path":"`+value+`","name":"отчёт.pdf","kind":"pdf","size":5,"available":true}`)
				} else {
					files = append(files,
						`{"path":"`+value+`","name":"missing.zip",`+
							`"available":false,"error":"unavailable"}`)
				}
			}
			io.WriteString(w, `{"files":[`+strings.Join(files, ",")+`]}`)
		case "/api/chat/c1/results/file":
			var body struct{ Path string }
			if r.Method != "POST" || json.NewDecoder(r.Body).Decode(&body) != nil {
				t.Error("Неверный файл результата", r.Method, body)
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			switch body.Path {
			case webmPath:
				w.Header().Set("Content-Type", "video/webm")
				w.Header().Set("Content-Length", "4")
				io.WriteString(w, "\x1a\x45\xdf\xa3")
			case pdfPath:
				w.Header().Set("Content-Type", "application/pdf")
				w.Header().Set("Content-Length", "5")
				io.WriteString(w, "%PDF-")
			default:
				t.Error("Неверный путь результата", body.Path)
				w.WriteHeader(http.StatusNotFound)
			}
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	})
	handler := func(q Query) Page { return Handle(t.Context(), port, q) }

	meta := handler(Query{
		Kind: "results", ChatID: "c1",
		Paths: []string{docPath, "bad/path", pdfPath, "/run/нет.zip", pdfPath},
	})
	if meta.Error != "" || len(meta.Results) != 4 {
		t.Fatalf("%+v", meta)
	}
	doc, invalid, pdf, missing := meta.Results[0], meta.Results[1], meta.Results[2], meta.Results[3]
	if !doc.Available || !doc.SizeKnown || doc.Size != 15 || doc.Kind != "markdown" ||
		doc.Name != "Мой файл.md" {
		t.Fatal(doc)
	}
	if !pdf.Available || pdf.Kind != "pdf" || pdf.Size != 5 || !pdf.SizeKnown {
		t.Fatal(pdf)
	}
	if invalid.Available || invalid.Error != "unavailable" || invalid.Path != "bad/path" {
		t.Fatal(invalid)
	}
	if missing.Available || missing.Error != "unavailable" {
		t.Fatal(missing)
	}
	if contentReads.Load() != 0 {
		t.Fatal("метаданные прочитали содержимое документа")
	}

	content := handler(Query{Kind: "resultText", ChatID: "c1", Path: docPath})
	if content.Error != "" || content.Result == nil || content.Result.Content != "# Привет\n" ||
		content.Result.Size != 15 || content.Result.Kind != "markdown" {
		t.Fatal(content)
	}
	if contentReads.Load() != 1 {
		t.Fatal("содержимое не прочитано по нажатию")
	}

	var out bytes.Buffer
	if reason := DownloadResult(t.Context(), port, "c1", docPath, &out); reason != "" ||
		out.String() != "# Привет\n" {
		t.Fatal(reason, out.String())
	}
	out.Reset()
	if reason := DownloadResult(t.Context(), port, "c1", pdfPath, &out); reason != "" ||
		out.String() != "%PDF-" {
		t.Fatal(reason, out.String())
	}
	out.Reset()
	if reason := DownloadResult(t.Context(), port, "c1", webmPath, &out); reason != "" ||
		out.String() != "\x1a\x45\xdf\xa3" {
		t.Fatal(reason, out.Bytes())
	}
}

// 413 на обоих маршрутах документов сохраняет причину ошибки для карточки.
// Ни предпросмотр, ни скачивание не получают содержимое большого файла.
func TestResultDocumentTooLarge(t *testing.T) {
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/documents/resolve":
			var body struct{ Path string }
			if json.NewDecoder(r.Body).Decode(&body) != nil || body.Path == "/run/large.txt" {
				w.WriteHeader(http.StatusRequestEntityTooLarge)
				return
			}
			io.WriteString(w, `{"ref":{"source":"chat:c1:0","path":"large.md"},"format":"markdown"}`)
		case "/api/documents/file":
			w.WriteHeader(http.StatusRequestEntityTooLarge)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	})
	for _, path := range []string{"/run/large.txt", "/run/large.md"} {
		page := Handle(t.Context(), port, Query{Kind: "resultText", ChatID: "c1", Path: path})
		if page.Error != "largeFile" || page.Result != nil {
			t.Fatal(page)
		}
		var out bytes.Buffer
		if reason := DownloadResult(t.Context(), port, "c1", path, &out); reason != "largeFile" || out.Len() != 0 {
			t.Fatal(reason, out.Len())
		}
	}
}

// Неизвестный путь и неподходящий тип ответа не записывают файл.
func TestResultDownloadRejectsInvalid(t *testing.T) {
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/chat/c1/results/file":
			w.Header().Set("Content-Type", "text/html")
			w.Header().Set("Content-Length", "5")
			io.WriteString(w, "<html>")
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	})
	var out bytes.Buffer
	if reason := DownloadResult(t.Context(), port, "c1", "/run/evil.pdf", &out); reason != "invalid" {
		t.Fatalf("получено %q, ожидалась ошибка типа", reason)
	}
	if out.Len() != 0 {
		t.Fatal("частичные байты записаны при отказе")
	}
	if reason := DownloadResult(t.Context(), port, "../c1", "/run/a.pdf", &out); reason != "invalid" {
		t.Fatal(reason)
	}
}
