//go:build linux && !android

package catalog

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"grigdesk.local/tools/client/core/internal/testserver"
	"grigdesk.local/tools/client/core/platform/connection"
	"grigdesk.local/tools/client/core/platform/events"
)

// Имитируем перезапуск окна с тем же каталогом профилей. Проверка
// подключения идёт через тестовый транспорт, без поиска рабочих установок.
func openPreview(t *testing.T, dir string, port int) {
	t.Helper()
	t.Setenv("HOME", dir)
	t.Setenv("XDG_CONFIG_HOME", dir)
	t.Setenv("GRIGDESK_HOME", dir)
	connection.Configure(dir, port, nil)
	t.Cleanup(func() { connection.Configure("", 0, nil) })
	discover := connection.Handle(t.Context(), 0, connection.Query{Kind: "discover"})
	if discover.Error != "" {
		t.Fatal(discover.Error)
	}
	connected := connection.Handle(t.Context(), 0, connection.Query{Kind: "connect", Target: 1})
	if connected.Error != "" || connected.Port != port {
		t.Fatal(connected.Error)
	}
}

// Очередь отдаёт список до готовности SSE. Отказ живого запроса не удаляет
// снимок, а успешный пустой каталог отзывает даже ранее доступные модели.
func TestPreviewStartup(t *testing.T) {
	var reads atomic.Int32
	release := make(chan struct{})
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.RequestURI() {
		case "/api/events":
			select {
			case <-release:
			case <-r.Context().Done():
				return
			}
			w.Header().Set("Content-Type", "text/event-stream")
			io.WriteString(w, ": ready\n\n")
			w.(http.Flusher).Flush()
			<-r.Context().Done()
		case "/api/providers?wait=1":
			switch reads.Add(1) {
			case 1:
				io.WriteString(w, `{"showAllModels":true,"providers":[{
					"id":"worker","name":"Работник","available":true,"updateAvailable":true,
					"version":"private","models":[{
						"id":"one","name":"Модель","efforts":["high"],"defaultEffort":"high"
					}],
					"modes":[{"id":"usual","label":"Обычный"}]
				}]}`)
			case 2:
				w.WriteHeader(503)
			default:
				io.WriteString(w, `{"providers":[]}`)
			}
		default:
			t.Error("Лишний запрос", r.URL)
		}
	})
	dir := t.TempDir()
	openPreview(t, dir, port)
	if previewPacket(port) != nil {
		t.Fatal("Первый запуск не должен показывать выдуманный каталог")
	}
	read := func() string {
		return Load(t.Context(), port, Query{Kind: "list"}).Error
	}
	if failure := read(); failure != "" {
		t.Fatal(failure)
	}
	openPreview(t, dir, port)
	feed := SubscribeUpdates(port)
	defer feed.Stop()
	start := make(chan []byte, 1)
	go func() { start <- feed.Next() }()
	select {
	case first := <-start:
		if !bytes.Contains(first, []byte(`"id":"one"`)) || !bytes.Contains(first, []byte("usual")) ||
			!bytes.Contains(first, []byte(`"defaultEffort":"high"`)) {
			t.Fatal(string(first))
		}
		for _, omit := range []string{"private", "showAllModels", "commands", "updateAvailable", "quotaLogin"} {
			if strings.Contains(string(first), omit) {
				t.Error("Снимок содержит служебное поле", omit)
			}
		}
	case <-time.After(3 * time.Second):
		t.Fatal("Снимок ждёт готовности сети")
	}
	close(release)
	if packet := string(feed.Next()); packet != `{"sync":true}` || reads.Load() != 1 {
		t.Fatal("Вход в поток потерян или произошла лишняя загрузка", packet)
	}
	if failure := read(); failure == "" || previewPacket(port) == nil {
		t.Fatal("Сбой удалил снимок")
	}
	if failure := read(); failure != "" || previewPacket(port) != nil {
		t.Fatal("Принятый пустой ответ не отменил снимок", failure)
	}
}

// При загрузке с диска применяются срок и версия схемы. Смена доступа
// или установки запрещает показ прежних значков до ответа сервера.
func TestPreviewInvalidation(t *testing.T) {
	port := testserver.ReadOnly(t, func(http.ResponseWriter, string) {
		t.Error("Локальная проверка не должна обращаться к серверу")
	})
	openPreview(t, t.TempDir(), port)
	put := func(data []byte) {
		save := connection.BeginPreview(port)
		save(data)
	}
	data := encodePreview(Catalog{Topbar: []providerMark{{
		ID:              "agent",
		QuotaLogin:      "private",
		UpdateAvailable: true,
	}}})
	if bytes.Contains(data, []byte("private")) || bytes.Contains(data, []byte("updateAvailable")) {
		t.Fatal("На диске оказались данные доступа или обновления")
	}

	for _, field := range []string{"installation", "credentials"} {
		put(data)
		before := connection.BeginPreview(port)
		event := events.Event{Name: "providers-update", Data: []byte(`{"` + field + `":"agent"}`)}
		updatePacket(port, event)
		before(data)
		if previewPacket(port) != nil {
			t.Error("Вернулся снимок после события", field)
		}
	}
	now := time.Now()
	for _, stamp := range []time.Time{now.Add(-previewLifetime), now.Add(time.Hour)} {
		var old preview
		if err := json.Unmarshal(data, &old); err != nil {
			t.Fatal(err)
		}
		old.Saved = stamp
		raw, _ := json.Marshal(old)
		put(raw)
		if previewPacket(port) != nil {
			t.Error("Принят снимок вне разрешённого срока")
		}
	}
	wrongSchema := bytes.Replace(data, []byte(`"schema":1`), []byte(`"schema":9`), 1)
	unknown := bytes.Replace(data, []byte(`"models":null`),
		[]byte(`"models":[{"provider":"other","id":"one"}]`), 1)
	for _, bad := range [][]byte{[]byte("{"), wrongSchema, unknown} {
		put(bad)
		if previewPacket(port) != nil {
			t.Error("Принят неподдерживаемый снимок")
		}
	}
}
