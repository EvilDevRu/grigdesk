//go:build linux && !android

package browser

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/jpeg"
	"net"
	"net/http"
	"net/http/httptest"
	"reflect"
	"sync/atomic"
	"testing"

	"grigdesk.local/tools/client/core/internal/testserver"
)

// Запросы клиента ограничены известными действиями. Проверяем, что содержимое
// поля ввода не переносится в запросы списка, открытия и снимка.
func TestCommands(t *testing.T) {
	for _, query := range []Query{
		{Kind: "prepare", ChatID: "chat", URL: "http://localhost:3000/"},
		{Kind: "frame", TabID: "tab"},
		{Kind: "pause", TabID: "tab", PageEpoch: 1, GrantEpoch: 2},
		{Kind: "click", TabID: "tab", FrameID: "shot", X: 0.5, Y: 0.75},
		{Kind: "scroll", TabID: "tab", FrameID: "shot", DeltaY: 400},
		{Kind: "key", TabID: "tab", FrameID: "shot", Key: "Enter"},
	} {
		query.Text = "secret"
		path, body := command(query)
		if path == "" || body == nil || body["text"] != nil {
			t.Fatal(query.Kind)
		}
	}
	for _, query := range []Query{
		{Kind: "prepare", ChatID: "../owner", URL: "https://example.test/"},
		{Kind: "prepare", ChatID: "owner", URL: "file:///page"},
		{Kind: "prepare", ChatID: "owner", URL: "https://user@site/"},
		{Kind: "pause", TabID: "tab", PageEpoch: 1},
		{Kind: "type", TabID: "tab", Text: "input"},
		{Kind: "click", TabID: "tab", FrameID: "shot", X: 1, Y: 0},
		{Kind: "scroll", TabID: "tab", FrameID: "shot", DeltaY: -4000},
		{Kind: "key", TabID: "tab", FrameID: "shot", Key: "F12"},
		{Kind: "evaluate", TabID: "tab", FrameID: "shot"},
	} {
		if _, body := command(query); body != nil {
			t.Fatal(query.Kind)
		}
	}
	status := Query{Kind: "status"}
	if !validResult(status, Result{Tabs: []Tab{}}) || validResult(status, Result{}) {
		t.Fatal("Пустой список вкладок должен отличаться от ответа без списка")
	}
	if Handle(context.Background(), 0, Query{Kind: "status"}).Error != "unavailable" {
		t.Fatal("Демо попыталось подключиться к серверу")
	}
}

// Проверяем настоящий обмен ключа на сессию, последовательность запросов и отказ
// устаревшей мутации без повтора. Для проверки JPEG строим собственный кадр.
func TestBrowserSession(t *testing.T) {
	testserver.Prepare(t)
	tab := Tab{
		ID: "tab", Kind: "chat", Key: "own", Origin: "https://example.test",
		PageEpoch: 1, GrantEpoch: 2, Paused: true,
	}
	var imageData bytes.Buffer
	if err := jpeg.Encode(&imageData, image.NewGray(image.Rect(0, 0, 64, 24)), nil); err != nil {
		t.Fatal(err)
	}
	frame := Result{Tab: &tab, FrameID: "shot", Data: base64.StdEncoding.EncodeToString(imageData.Bytes())}
	var writes atomic.Int32
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-GrigDesk-Api", "0.1")
		if testserver.AuthState(w, r) {
			return
		}
		if r.URL.Path == "/api/auth/window-session" && r.Header.Get("X-GrigDesk-Window-Key") == testserver.Key {
			w.Header().Set("Set-Cookie", "grigdesk_sid=test; Path=/; HttpOnly; SameSite=Lax; Max-Age=600")
			return
		}
		if r.Header.Get("Cookie") != "grigdesk_sid=test" || r.Header.Get("X-GrigDesk-Window-Key") != "" {
			t.Error("Отсутствует сессия или передан ключ")
			w.WriteHeader(403)
			return
		}
		if r.Method == "GET" && r.URL.Path == endpoint {
			json.NewEncoder(w).Encode(Result{Tabs: []Tab{tab}})
			return
		}
		var payload map[string]any
		if r.Method != "POST" || r.URL.Path != endpoint+"/tab" ||
			json.NewDecoder(r.Body).Decode(&payload) != nil || payload["tabId"] != tab.ID {
			t.Error("Неверная команда")
			w.WriteHeader(400)
			return
		}
		if payload["action"] == "frame" {
			json.NewEncoder(w).Encode(frame)
			return
		}
		expected := map[string]any{"action": "type", "tabId": tab.ID, "frameId": "shot", "text": "ABC"}
		if !reflect.DeepEqual(payload, expected) {
			t.Error("Отправлены лишние поля")
		}
		writes.Add(1)
		w.WriteHeader(409)
	}))
	defer api.Close()
	port := api.Listener.Addr().(*net.TCPAddr).Port
	ask := func(query Query) Result {
		return Handle(context.Background(), port, query)
	}

	list := ask(Query{Kind: "status"})
	if list.Error != "" || len(list.Tabs) != 1 || list.Tabs[0] != tab {
		t.Fatal(list.Error)
	}
	query := Query{Kind: "frame", TabID: tab.ID}
	if got := ask(query); got.FrameID != "shot" || got.Data != frame.Data {
		t.Fatal(got.Error)
	}
	input := Query{Kind: "type", TabID: tab.ID, FrameID: "shot", Text: "ABC"}
	if ask(input).Error != "expired" || writes.Load() != 1 {
		t.Fatal("Потерян отказ или повторена мутация")
	}
	withPath := tab
	withPath.Origin += "/login?token=test"
	if validTab(withPath) {
		t.Fatal("Панель приняла полный URL вместо источника")
	}
	if validResult(Query{Kind: "frame", TabID: "other"}, frame) {
		t.Fatal("Принят кадр другой вкладки")
	}
	frame.Data = "https://example.test/page"
	if validResult(query, frame) {
		t.Fatal("Принят сетевой адрес вместо JPEG")
	}
}
