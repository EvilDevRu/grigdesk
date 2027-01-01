//go:build linux && !android

package catalog

import (
	"io"
	"net/http"
	"path/filepath"
	"testing"
	"time"

	"grigdesk.local/tools/client/core/internal/testserver"
	"grigdesk.local/tools/client/core/platform/connection"
)

// После готовности подписки окно читает полный список и получает событие
// установки. Меню исполнителей остаётся в памяти при чтении и обновлении.
func TestCatalogInMemory(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("HOME", dir)
	t.Setenv("XDG_CONFIG_HOME", dir)
	t.Setenv("GRIGDESK_HOME", dir)
	ready := make(chan struct{})
	release := make(chan struct{})
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.RequestURI() {
		case "GET /api/events":
			w.Header().Set("Content-Type", "text/event-stream")
			io.WriteString(w, ": ready\n\n")
			close(ready)
			w.(http.Flusher).Flush()
			select {
			case <-release:
				io.WriteString(w, "event: providers-update\ndata: {\"installation\":\"x\"}\n\n")
				w.(http.Flusher).Flush()
				<-r.Context().Done()
			case <-r.Context().Done():
			}
		case "GET /api/providers?wait=1":
			io.WriteString(w, `{"providers":[
				{"id":"one","available":true,"models":[{"id":"chat"}]},
				{"id":"two","available":true,"models":[{"id":"chat"}]}
			]}`)
		default:
			t.Error("Лишний запрос", r.Method, r.URL)
			w.WriteHeader(http.StatusBadRequest)
		}
	})
	connection.Configure(dir, port, nil)
	t.Cleanup(func() { connection.Configure("", 0, nil) })
	if reply := connection.Handle(t.Context(), 0, connection.Query{Kind: "discover"}); reply.Error != "" {
		t.Fatal(reply.Error)
	}
	connected := connection.Handle(t.Context(), 0, connection.Query{Kind: "connect", Target: 1})
	if connected.Error != "" || connected.Port != port {
		t.Fatal(connected.Error)
	}

	feed := SubscribeUpdates(port)
	defer feed.Stop()
	timeout := time.AfterFunc(5*time.Second, feed.Stop)
	defer timeout.Stop()
	if packet := string(feed.Next()); packet != `{"sync":true}` {
		t.Fatal("Ожидалось подтверждение готовности потока", packet)
	}
	select {
	case <-ready:
	default:
		t.Fatal("Подтверждение пришло до открытия потока сервером")
	}

	page := Load(t.Context(), port, Query{Kind: "list"})
	if page.Error != "" || len(page.Rows.Models) != 2 || len(page.Rows.Topbar) != 2 {
		t.Fatal(page)
	}
	close(release)
	if packet := string(feed.Next()); packet != `{"sync":true,"installation":"x"}` {
		t.Fatal("Потеряно событие установки", packet)
	}
	if matches, err := filepath.Glob(filepath.Join(dir, "preview-*.json")); err != nil || len(matches) > 0 {
		t.Fatal("Появился файл каталога", matches, err)
	}
}
