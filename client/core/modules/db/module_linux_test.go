//go:build linux && !android

package db

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"

	"grigdesk.local/tools/client/core/internal/testserver"
)

// Выполняем команды в порядке сценария. Проверяем не только HTTP, но и
// отсутствие полей транспорта и служебных записей в ответе для QML.
func remote(t *testing.T, handler http.HandlerFunc) func(Query) Reply {
	t.Helper()
	port := testserver.Session(t, handler)
	return func(q Query) Reply {
		t.Helper()
		r := Handle(t.Context(), port, q)
		encoded, err := json.Marshal(r)
		if err != nil || strings.Contains(string(encoded), "PRIVATE") {
			t.Fatal("Приватное поле в ответе или неверный формат", q.Kind)
		}
		return r
	}
}

// При входе оба пароля передаются по одному разу. ID туннеля разрешён
// только для соединения с базой, он не меняет допуск к командам SSH.
func TestLoginAndProfiles(t *testing.T) {
	var count atomic.Int32
	call := remote(t, func(w http.ResponseWriter, r *http.Request) {
		count.Add(1)
		if r.Method != "POST" || r.Header.Get("Origin") != "http://"+r.Host {
			t.Error("Ожидалась запись из собственного окна")
		}
		raw, _ := io.ReadAll(r.Body)
		tunnel := r.Header.Get("X-GrigDesk-SSH-Session-Id")
		kind := r.Header.Get("Content-Type")
		switch r.URL.RequestURI() {
		case "/api/db/profiles":
			if kind != "application/json" || strings.Contains(string(raw), "PRIVATE") ||
				strings.Contains(string(raw), `"password"`) || tunnel != "" {
				t.Error("Секрет попал в профиль")
			}
			io.WriteString(w, `{"id":"shop","password":"PRIVATE"}`)
		case "/api/ssh/connections/bastion/sessions":
			if kind != "application/octet-stream" || tunnel != "" || string(raw) != "ssh-PRIVATE" {
				t.Error("Неверные параметры входа SSH")
			}
			io.WriteString(w, `{"session":{"id":"ssh-1","user":"PRIVATE"}}`)
		case "/api/db/profiles/shop/sessions?access=chat":
			if kind != "application/octet-stream" || tunnel != "ssh-1" || string(raw) != "db-PRIVATE" {
				t.Error("Неверные параметры входа БД")
			}
			io.WriteString(w, `{"session":{"id":"live","handle":"PRIVATE","agentAllowed":false}}`)
		default:
			t.Error("Лишний запрос", r.URL.Path)
			w.WriteHeader(404)
		}
	})

	p := Profile{
		ProjectID: "shop",
		Label:     "shop",
		Role:      "read",
		Via:       "ssh",
		Engine:    "external-mysql",
		User:      "reader",
		Host:      "db.example.test",
		Port:      3306,
	}
	saved := call(Query{
		Kind:    "save",
		Profile: p,
	})
	ssh := call(Query{
		Kind:     "openSSH",
		ID:       "bastion",
		Password: "ssh-PRIVATE",
	})
	db := call(Query{
		Kind:     "open",
		ID:       saved.ID,
		Tunnel:   ssh.ID,
		Password: "db-PRIVATE",
	})

	if saved.ID != "shop" || ssh.ID != "ssh-1" || db.ID != "live" || count.Load() != 3 {
		t.Fatal(saved.Error, ssh.Error, db.Error, count.Load())
	}
}

// Ошибка нового адресного маршрута не открывает старый допуск для проекта.
// Включение подтверждается только ожидаемым ответом на тот же чат и срок.
func TestGrantNeverFallsBack(t *testing.T) {
	var count atomic.Int32
	call := remote(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/db/sessions/live/chat-access" || r.Method != "PUT" {
			t.Error("Неверный допуск", r.URL.Path)
		}
		var req Query
		if json.NewDecoder(r.Body).Decode(&req) != nil || req.Generation != 2 ||
			req.ChatKey != "chat" || req.Duration != "turn" || req.RunID != "run-1" {
			t.Error("Неполная область допуска")
		}
		switch count.Add(1) {
		case 1:
			w.WriteHeader(404)
			io.WriteString(w, `{"error":"PRIVATE","message":"PRIVATE"}`)
		case 2:
			io.WriteString(w, `{"id":"live","agentAllowed":true}`)
		case 3:
			io.WriteString(w, `{"id":"live","agentAllowed":true,"chatAccess":{"chatKey":"chat","duration":"turn"}}`)
		default:
			t.Error("Повтор записи")
		}
	})
	q := Query{
		Kind:       "grant",
		ID:         "live",
		Generation: 2,
		Duration:   "turn",
		RunID:      "run-1",
		ChatKey:    "chat",
	}
	if call(q).Error == "" || count.Load() != 1 || call(q).Error != "dbGrantUnavailable" ||
		call(q).Error != "" || count.Load() != 3 {
		t.Fatal("Переход к более широкому допуску или неверная квитанция")
	}
}

// Решение об отправке связано с одноразовым вопросом. В HTTP уходят
// только отмеченные имена столбцов, сами значения остаются у сервера.
func TestReviewAndPolling(t *testing.T) {
	call := remote(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "GET /api/db/sessions":
			io.WriteString(w, `{"sessions":[{
                "id":"live","agentAllowed":true,"chatAccess":{"chatKey":"chat"},"handle":"PRIVATE"
            }]}`)
		case "GET /api/db/requests":
			io.WriteString(w, `{"waiting":[{
                "pid":"p1","sessionId":"live","chatKey":"chat","phase":"release",
                "query":"PRIVATE","preview":{"rows":[{"id":"PRIVATE"}]}
            }]}`)
		case "GET /api/db/requests/p1":
			io.WriteString(w, `{"detail":{
                "pid":"p1","sessionId":"live","chatKey":"chat","phase":"release","query":"SELECT ...",
                "preview":{"rows":[{"id":7,"email":"test@example.test"}],"totalRows":1}
            }}`)
		case "POST /api/db/requests/p1":
			raw, _ := io.ReadAll(r.Body)
			if string(raw) != `{"allow":true,"fields":["id"],"phase":"release"}` {
				t.Error("Вопрос или столбцы подменены")
			}
			io.WriteString(w, `{"ok":true}`)
		case "GET /api/db/queries/q1":
			io.WriteString(w, `{"id":"q1","sessionId":"live","state":"done","text":"PRIVATE",
                "result":{"rows":[{"id":42}],"totalRows":1}}`)
		default:
			t.Error("Лишний запрос", r.URL.Path)
			w.WriteHeader(404)
		}
	})
	page := call(Query{Kind: "watch"})
	if len(page.Waiting) != 1 {
		t.Fatal(page.Error, page.ReviewError)
	}

	q := page.Waiting[0]
	check := Query{
		Kind:      "inspect",
		ID:        q.PID,
		SessionID: q.SessionID,
		ChatKey:   q.ChatKey,
		Phase:     q.Phase,
	}
	detail := call(check).Detail
	if detail == nil || detail.Preview == nil || len(detail.Preview.Fields) != 2 {
		t.Fatal("Потерян выбранный предпросмотр")
	}
	check.ChatKey = "other"
	if call(check).Error != "invalid" {
		t.Fatal("Выдан предпросмотр другого чата")
	}

	reply := call(Query{
		Kind:   "answer",
		ID:     q.PID,
		Phase:  q.Phase,
		Allow:  true,
		Fields: []string{"id"},
	})
	if reply.Error != "" {
		t.Fatal(reply.Error)
	}
	if call(Query{
		Kind:      "poll",
		ID:        "q1",
		SessionID: "another",
	}).Error != "invalid" {
		t.Fatal("Показан чужой результат")
	}
	done := call(Query{
		Kind:      "poll",
		ID:        "q1",
		SessionID: "live",
	})
	if done.Result == nil || done.State != "done" || *done.Result.Rows[0][0] != "42" {
		t.Fatal(done.Error)
	}
}

// В редактор передаём только запрос собственного генератора. Серверный текст
// и произвольная команда человека не должны подменить шаблон просмотра.
func TestBrowsePreview(t *testing.T) {
	var sent atomic.Value
	call := remote(t, func(w http.ResponseWriter, r *http.Request) {
		var command Query
		if r.Method != "POST" || r.URL.Path != "/api/db/sessions/live/query" ||
			json.NewDecoder(r.Body).Decode(&command) != nil {
			t.Error("Неверная команда просмотра")
		}
		sent.Store(command.Text)
		io.WriteString(w, `{"queryId":"q1","previewText":"PRIVATE","text":"PRIVATE"}`)
	})

	q := Query{
		Kind:   "browse",
		ID:     "live",
		Browse: "tables",
		Mode:   "data",
		Text:   "orders",
	}
	if r := call(q); r.ID != "q1" || r.PreviewText != sent.Load() || r.PreviewText == "" {
		t.Fatal("Показанный запрос отличается от отправленного")
	}
	q.Kind = "query"
	q.Text = "SELECT 1"
	if r := call(q); r.ID != "q1" || r.PreviewText != "" || sent.Load() != q.Text {
		t.Fatal("Ручной запрос стал шаблоном")
	}
}

// Реестр может одновременно сообщить о встроенном, внешнем и повреждённом
// драйверах. Команда установки не даёт разрешения применять неизвестный пакет.
func TestDriverCatalogAndReview(t *testing.T) {
	digest := strings.Repeat("a", 64)
	call := remote(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "GET /api/db/engines":
			io.WriteString(w, `{
                "engines":[
                    {"id":"db","label":"DB","capabilities":{"schema":true,"defaultPort":9000}},
                    {"id":"ext","label":"External","capabilities":{"schema":true,"ssh":false,"cancel":true}}
                ],
                "installs":{"ext":{"version":"1.0.0","restartRequired":true,"extra":"PRIVATE"}},
                "errors":[{"id":"broken","message":"PRIVATE"}]
            }`)
		case "GET /api/db/profiles":
			io.WriteString(w, `{"profiles":[]}`)
		case "POST /api/db/engine-installs/jobs":
			fmt.Fprintf(w, `{"job":{"id":"preview","status":"ready","reviewToken":%q,"preview":{
                "name":"New","id":"ext","target":{"sha":"abc","tag":"v2.0.0"},"replaces":{"kind":"managed"}
            }}}`, digest)
		case "POST /api/db/engine-installs/jobs/preview/apply":
			var data Query
			if json.NewDecoder(r.Body).Decode(&data) != nil || data.ReviewToken != digest {
				t.Error("Неверный токен установки")
			}
			io.WriteString(w, `{"job":{"id":"preview","status":"awaiting_restart"}}`)
		default:
			t.Error("Лишний запрос", r.URL.Path)
			w.WriteHeader(404)
		}
	})

	catalog := call(Query{Kind: "list"})
	if len(catalog.Engines) != 2 || catalog.Engines[0].Capabilities.DefaultPort != 9000 ||
		catalog.Engines[0].External || !catalog.Engines[1].External || !catalog.Engines[1].Restart ||
		*catalog.Engines[1].Capabilities.SSH || catalog.Broken[0] != "broken" {
		t.Fatal("Потеряны возможности драйверов", catalog.Error)
	}
	q := call(Query{
		Kind:    "install",
		URL:     "https://example.test/driver",
		Version: "2.0.0",
	})
	if q.Job == nil || q.Job.Preview == nil || q.Job.Preview.Target.Tag != "v2.0.0" {
		t.Fatal(q.Error)
	}
	if call(Query{
		Kind:        "apply",
		ID:          q.Job.ID,
		ReviewToken: "missing",
	}).Error != "invalid" {
		t.Fatal("Установка без токена")
	}
	done := call(Query{
		Kind:        "apply",
		ID:          q.Job.ID,
		ReviewToken: q.Job.ReviewToken,
	})
	if done.Job == nil || done.Job.Status != "awaiting_restart" {
		t.Fatal(done.Error)
	}
}
