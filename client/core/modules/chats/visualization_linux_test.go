//go:build linux && !android

package chats

import (
	"encoding/json"
	"html"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"grigdesk.local/tools/client/core/internal/testserver"
)

// Даже ошибочная разметка не должна превращать адрес устройства в путь к файлу.
// В демонстрации нет разрешённого сервера для чтения документов.
func TestVisualizationPaths(t *testing.T) {
	for _, path := range []string{
		"/a.html", "/папка/файл 2.HTM", "/a_b/main.HTML",
	} {
		if !visualizationPath(path) {
			t.Error(path)
		}
	}
	for _, path := range []string{
		"http://example.org/a.html", "file:///a.html", "/a//b.htm", "a.htm", "/x.gif",
		"/bad\u0000.html", "/bad\u202E.html", "/.git/index.htm", "/a/../b.htm", "/a\\b.html",
	} {
		if visualizationPath(path) {
			t.Error(path)
		}
	}
	q := Query{Kind: "visualization", ChatID: "test", Text: "/a.htm"}
	if Handle(t.Context(), 0, q).Error == "" {
		t.Fatal("У демо появился доступ к файлу")
	}
}

// Проверяем обмен через авторизованный транспорт и отдельный однократный просмотр.
// Кавычки и закрывающий тег внутри HTML не должны выйти за пределы srcdoc.
func TestVisualization(t *testing.T) {
	path := "/каталог/макет (3).html"
	content := "<p>текст & \"</iframe><script>alert(1)</script>"
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		var request map[string]string
		err := json.NewDecoder(r.Body).Decode(&request)
		if r.Method != "POST" || r.URL.RequestURI() != "/api/chat/test/visualization" ||
			err != nil || len(request) != 1 || request["path"] != path {
			t.Error("Неверный запрос макета")
			w.WriteHeader(404)
			return
		}
		json.NewEncoder(w).Encode(map[string]string{"content": content, "previewUrl": "file:///a"})
	})
	q := Query{Kind: "visualization", ChatID: "test", Text: path}
	page := Handle(t.Context(), port, q)
	if page.Error != "" || !strings.HasPrefix(page.PreviewURL, "http://127.0.0.1:") {
		t.Fatalf("Не создан локальный просмотр: %s", page.Error)
	}

	client := &http.Client{Timeout: 2 * time.Second, Transport: &http.Transport{DisableKeepAlives: true}}
	for _, kind := range []string{"method", "host", "query", "path"} {
		req, err := http.NewRequest("GET", page.PreviewURL, nil)
		if err != nil {
			t.Fatal("Неожиданный формат ссылки")
		}
		switch kind {
		case "method":
			req.Method = "POST"
		case "host":
			req.Host = "other.example"
		case "query":
			req.URL.RawQuery = "extra"
		case "path":
			req.URL.Path = "/"
		}
		res, err := client.Do(req)
		if err != nil || res.StatusCode != 404 {
			t.Fatal("Отказ не получен", kind)
		}
		res.Body.Close()
	}

	res, err := client.Get(page.PreviewURL)
	if err != nil {
		t.Fatal("Макет не открылся")
	}
	defer res.Body.Close()
	body, err := io.ReadAll(res.Body)
	csp := res.Header.Get("Content-Security-Policy")
	if err != nil || res.StatusCode != 200 || res.Header.Get("Cache-Control") != "no-store" ||
		!strings.Contains(csp, "default-src 'none'") || !strings.Contains(csp, "form-action 'none'") ||
		!strings.Contains(string(body), "sandbox=\"allow-scripts\"") ||
		!strings.Contains(string(body), html.EscapeString(content)) ||
		strings.Contains(string(body), content) {
		t.Fatal("Нарушена изоляция документа")
	}

	if repeat, err := client.Get(page.PreviewURL); err == nil {
		repeat.Body.Close()
		if repeat.StatusCode == 200 {
			t.Fatal("Повторное открытие одноразовой ссылки")
		}
	}
}
