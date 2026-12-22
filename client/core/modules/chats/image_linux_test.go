//go:build linux && !android

package chats

import (
	"bytes"
	"image"
	"image/png"
	"net/http"
	"testing"

	"grigdesk.local/tools/client/core/internal/testserver"
)

// Даже абсолютный путь и адрес file на Linux должны превратиться в запрос
// к серверу беседы. Пробелы и уже закодированный процент обрабатываются один раз.
func TestImagePath(t *testing.T) {
	for name, expected := range map[string]string{
		"/dir/a%20b.png":                     "/api/chat/chat1/image?path=%2Fdir%2Fa+b.png",
		"file:///tmp/a.jpeg":                 "/api/chat/chat1/image?path=%2Ftmp%2Fa.jpeg",
		"subdir/50%25.gif":                   "/api/chat/chat1/image?path=subdir%2F50%25.gif",
		"/api/chat/attachment/id-a%20b.webp": "/api/chat/attachment/id-a%20b.webp",
	} {
		if got := imagePath("chat1", name); got != expected {
			t.Errorf("%q → %q", name, got)
		}
	}

	for _, name := range []string{
		"//other/a.png", "https://other/a.png", "file://other/etc/test.jpg", "blob:foo.jpg",
		"data:image/png;base64,aa", "/api/chat/other/image", "/api/chat/attachment/%2Fx.png",
		"/api/other.jpg", "../outside.png", "%2e%2e/test.png", "a.svg", "x.png?d=1",
		"x.png#target", "a%00b.png", "qrc:/icon.png", "image://test/foo.png",
	} {
		if got := imagePath("chat1", name); got != "" {
			t.Errorf("Неожиданный маршрут %q → %q", name, got)
		}
	}
	if imagePath("../x", "image.png") != "" {
		t.Fatal("Путь вместо идентификатора")
	}
}

// Проверяем настоящий обмен сессии, сигнатуру и лимит на распакованное тело.
// Вложения и результаты агента обслуживаются только заранее заданными маршрутами.
func TestImageRequest(t *testing.T) {
	var data bytes.Buffer
	if err := png.Encode(&data, image.NewGray(image.Rect(0, 0, 32, 16))); err != nil {
		t.Fatal(err)
	}
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		w.Header().Set("Content-Type", "image/png")
		switch path {
		case "/api/chat/a/image?path=graph.png", "/api/chat/attachment/file.png":
			w.Write(data.Bytes())
		case "/api/chat/a/image?path=bad.png":
			w.Write([]byte("<svg/>"))
		case "/api/chat/a/image?path=large.png":
			w.Write(make([]byte, 10_000_001))
		case "/api/chat/a/image?path=wrong.png":
			w.Header().Set("Content-Type", "image/jpeg")
			w.Write(data.Bytes())
		case "/api/chat/a/image?path=missing.png":
			w.WriteHeader(404)
		default:
			t.Error(path)
			w.WriteHeader(500)
		}
	})

	for _, path := range []string{"graph.png", "/api/chat/attachment/file.png"} {
		q := Query{
			Kind:   "image",
			ChatID: "a",
			Text:   path,
		}
		if result := Handle(t.Context(), port, q); result.Error != "" || !bytes.Equal(result.Image, data.Bytes()) {
			t.Error(path, result.Error)
		}
	}
	for path, expected := range map[string]string{
		"bad.png":                 "invalid",
		"large.png":               "oversized",
		"wrong.png":               "invalid",
		"missing.png":             "expired",
		"https://other/graph.png": "invalid",
	} {
		q := Query{
			Kind:   "image",
			ChatID: "a",
			Text:   path,
		}
		result := Handle(t.Context(), port, q)
		if result.Error != expected || result.Image != nil {
			t.Error(path, result.Error)
		}
	}
}
