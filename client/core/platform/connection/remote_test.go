package connection

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/tls"
	"encoding/base32"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"golang.org/x/net/websocket"

	"grigdesk.local/tools/client/core/platform/transport"
)

type peer struct {
	*httptest.Server
	t             *testing.T
	pin           string
	code          string
	payload       string
	paired        atomic.Bool
	revoked       atomic.Bool
	calls         atomic.Int32
	mu            sync.Mutex
	client        []byte
	socket        string
	beforeSummary func()
}

// Настоящий TLS-сервер запрашивает клиентский сертификат, но до pair
// не разрешает доступ к данным. Пин строится по выданному сервером DER.
func newPeer(t *testing.T) *peer {
	t.Helper()
	p := &peer{t: t}
	p.Server = httptest.NewUnstartedServer(http.HandlerFunc(p.serve))
	p.Server.Config.ErrorLog = log.New(io.Discard, "", 0)
	p.Server.TLS = &tls.Config{ClientAuth: tls.RequireAnyClientCert, MinVersion: tls.VersionTLS13}
	p.Server.StartTLS()
	t.Cleanup(p.Server.Close)

	pin := sha256.Sum256(p.Server.Certificate().Raw)
	p.pin = hex.EncodeToString(pin[:])
	port := p.Server.Listener.Addr().(*net.TCPAddr).Port
	payload := binary.BigEndian.AppendUint16([]byte{4, 127, 0, 0, 1}, uint16(port))
	payload = append(payload, pin[:]...)
	secret := bytes.Repeat([]byte{73}, 24)
	p.code = base64.RawURLEncoding.EncodeToString(secret)
	encoded := base32.StdEncoding.WithPadding(base32.NoPadding)
	p.payload = "GRIGDESK:PAIR:1:" + encoded.EncodeToString(append(payload, secret...))
	return p
}

// Сертификат подтверждается на всех путях, в том числе у SSE. Запрещены
// перенос cookie и локального ключа, а также повтор hello на сокете привязки.
func (p *peer) serve(w http.ResponseWriter, r *http.Request) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.calls.Add(1)
	w.Header().Set("X-GrigDesk-Api", "0.1")
	if r.Header.Get("Cookie") != "" || r.Header.Get("X-GrigDesk-Window-Key") != "" {
		p.t.Error("Локальная авторизация при удалённом входе")
	}
	cert := r.TLS.PeerCertificates[0].Raw
	if p.client != nil && !bytes.Equal(p.client, cert) {
		p.t.Error("Потерян сертификат клиента")
	}
	p.client = cert
	if p.revoked.Load() {
		w.WriteHeader(403)
		fmt.Fprint(w, `{"error":"device_revoked"}`)
		return
	}
	if r.URL.Path == "/api/client/pair" {
		var body struct{ Code string }
		if r.Method != "POST" || json.NewDecoder(r.Body).Decode(&body) != nil || body.Code != p.code {
			p.t.Error("Неверное тело привязки")
		}
		p.socket = r.RemoteAddr
		p.paired.Store(true)
		fmt.Fprintf(w, `{"device":{"id":"fixture"},"server":{"fp":"%s"}}`, p.pin)
		return
	}
	if p.socket == r.RemoteAddr {
		p.t.Error("После привязки не обновилось соединение TLS")
	}
	if !p.paired.Load() {
		fmt.Fprintf(w, `{"product":"grigdesk","name":"GrigDesk","fp":"%s","device":null}`, p.pin)
		return
	}
	switch r.URL.Path {
	case "/api/system/runtime-identity":
		fmt.Fprint(w, `{"api":{"major":0,"minor":7}}`)
	case "/api/factory/widget-summary":
		if p.beforeSummary != nil {
			p.beforeSummary()
		}
		fmt.Fprint(w, `{"running":5,"waiting":2,"stalled":1,"at":"2026-03-05T05:30:18Z"}`)
	case "/api/client/hello":
		fmt.Fprintf(w, `{"product":"grigdesk","name":"Рабочая станция","fp":"%s",
			"device":{"id":"fixture"}}`, p.pin)
	case "/api/events":
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, "event: chat-done\ndata: {}\n\n")
	case "/api/ssh/shell/terminal":
		if r.Header.Get("Origin") != p.URL {
			p.t.Error("Не передан Origin терминала")
		}
		websocket.Handler(func(socket *websocket.Conn) {
			defer socket.Close()
			if err := websocket.Message.Send(socket, "fixture"); err != nil {
				p.t.Error(err)
			}
		}).ServeHTTP(w, r)
	case "/api/db/run":
		if r.Header.Get("X-GrigDesk-SSH-Session-Id") != "tunnel" || r.Header.Get("Origin") != p.URL {
			p.t.Error("Не переданы данные сессии БД")
		}
		w.WriteHeader(409)
		io.WriteString(w, `{"error":"session_expired"}`)
	case "/api/tracker":
		if r.Header.Get("X-GrigDesk-Tracker-Generation") != "0" ||
			r.Header.Get("X-GrigDesk-Tracker-Refresh") != "background" ||
			r.Header.Get("X-GrigDesk-SSH-Session-Id") != "" {
			p.t.Error("Неверные заголовки трекера")
		}
		io.WriteString(w, "{}")
	case "/api/update":
		if r.Method != "POST" || r.Header.Get("Origin") != p.URL {
			p.t.Error("Не передан Origin записи")
		}
		io.WriteString(w, "{}")
	default:
		p.t.Error("Неожиданный маршрут", r.URL.Path)
		w.WriteHeader(404)
	}
}

// Код не покидает устройство до подтверждения. Профиль публикуется только
// после успешного hello, а секреты остаются вне файла и снимка QML.
func TestPairingAndReturn(t *testing.T) {
	m := testManager(t)
	ctx := t.Context()
	p := newPeer(t)
	var sealed string
	m.vault = func(input string) (string, bool) {
		if input != "" {
			sealed = input
		}
		return sealed, true
	}

	m.load()
	preview := Query{Kind: "preview", Text: p.payload}
	result := m.request(ctx, preview)
	if result.Preview != strings.TrimPrefix(p.URL, "https://") || p.calls.Load() != 0 || sealed != "" {
		t.Fatal("Предпросмотр открыл подключение или прочитал ключ")
	}
	m.request(ctx, Query{Kind: "cancel"})
	if result := m.request(ctx, Query{Kind: "pair"}); result.Error != "pairExpired" || p.calls.Load() != 0 {
		t.Fatal(result)
	}

	m.request(ctx, preview)
	result = m.request(ctx, Query{Kind: "pair"})
	if result.Error != "" || result.Port != -1 || len(result.Computers) != 1 || p.calls.Load() != 2 {
		t.Fatal(result, p.calls.Load())
	}
	if result.Computers[0].Name != "Рабочая станция" || sealed == "" || !transport.Valid(-1) {
		t.Fatal("Не сохранён выбранный профиль")
	}
	files, err := os.ReadFile(filepath.Join(m.dir, profileFile))
	if err != nil {
		t.Fatal(err)
	}
	reply, _ := json.Marshal(result)
	for _, sensitive := range []string{"PRIVATE KEY", "CERTIFICATE", p.code, p.payload} {
		if bytes.Contains(files, []byte(sensitive)) || bytes.Contains(reply, []byte(sensitive)) {
			t.Fatal("В открытые данные попал секрет")
		}
	}

	checkRemoteRequests(t)
	checkRemoteModules(t)
	checkSavedChoice(t, m, p)
}

// Тот же транспорт работает после входа и с запросами модулей, и с потоком
// событий. Невыбранный профиль не должен попасть в действующий канал.
func checkRemoteRequests(t *testing.T) {
	t.Helper()
	ctx := t.Context()
	if _, err := transport.Request(ctx, -1, "POST", "/api/update", []byte("{}"), "application/json"); err != "" {
		t.Fatal(err)
	}
	stream, failure := transport.OpenEvents(ctx, -1)
	if failure != "" {
		t.Fatal(failure)
	}
	defer stream.Close()
	data, err := io.ReadAll(stream)
	if err != nil || !bytes.Contains(data, []byte("chat-done")) {
		t.Fatal(err)
	}
	if _, failure := transport.Get(ctx, -2, "/api/update"); failure != "invalid" {
		t.Fatal("Запрос попал на другую машину")
	}
}

// Туннель, фоновое чтение трекера и терминал используют ту же проверенную
// машину. Сессионный заголовок не должен попадать в запросы других разделов.
func checkRemoteModules(t *testing.T) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	query := func(path string) string {
		_, failure := transport.SessionRequest(ctx, -1, "DELETE", path, nil, "", "tunnel")
		return failure
	}
	if query("/api/db/run") != "api:session_expired" || query("/api/tracker") != "invalid" {
		t.Fatal("Нарушена передача сессии БД")
	}

	opts := transport.Options{Generation: new(int64), Background: true}
	if _, failure := transport.Exchange(ctx, -1, "GET", "/api/tracker", nil, opts); failure != "" {
		t.Fatal(failure)
	}
	socket := transport.OpenSocket(ctx, -1, "/api/ssh/shell/terminal")
	if socket == nil {
		t.Fatal("Не открылся терминал по WSS")
	}
	defer socket.Close()
	deadline, _ := ctx.Deadline()
	socket.SetReadDeadline(deadline)
	var reply string
	if err := websocket.Message.Receive(socket, &reply); err != nil || reply != "fixture" {
		t.Fatal(err, reply)
	}
}

// Приоритет сохранённой машины не зависит от установки локального сервера.
// При ошибке переключения сохраняются действующий транспорт и выбор на диске.
func checkSavedChoice(t *testing.T, previous *manager, p *peer) {
	t.Helper()
	m := testManager(t)
	m.dir = previous.dir
	m.vault = previous.vault
	m.discover = func() installation {
		return installation{port: 8140}
	}
	ctx := t.Context()
	m.explicit = 8140
	m.check = func(context.Context, int) string {
		return ""
	}
	if m.load().Target != here || m.openLocal(ctx, true).Port != 8140 {
		t.Fatal("Разовый локальный вход не переопределил удалённый профиль")
	}
	m.explicit = 0

	saved := m.load()
	if saved.Target != -1 || len(saved.Computers) != 2 {
		t.Fatal(saved)
	}
	selectRemote := Query{Kind: "connect", Target: saved.Target}
	if result := m.request(ctx, selectRemote); result.Port != -1 || result.Error != "" {
		t.Fatal(result)
	}
	m.check = func(context.Context, int) string {
		return "portConflict"
	}
	selectLocal := Query{Kind: "connect", Target: here}
	failed := m.request(ctx, selectLocal)
	if failed.Error != "portConflict" || m.current != -1 || !transport.Valid(-1) {
		t.Fatal(failed)
	}

	p.paired.Store(false)
	if reply := m.ping(ctx); reply.Error != "unpaired" {
		t.Fatal(reply)
	}
	if result := m.request(ctx, selectRemote); result.Error != "unpaired" || m.load().Target != -1 {
		t.Fatal(result)
	}

	p.revoked.Store(true)
	if result := m.request(ctx, selectRemote); result.Error != "revoked" {
		t.Fatal(result)
	}
	m.request(ctx, Query{Kind: "preview", Text: p.payload})
	if result := m.request(ctx, Query{Kind: "pair"}); result.Error != "revoked" {
		t.Fatal(result)
	}

	m.check = func(context.Context, int) string {
		return ""
	}
	if result := m.request(ctx, selectLocal); result.Port != 8140 || transport.Valid(-1) {
		t.Fatal(result)
	}
	if m.load().Target != here {
		t.Fatal("Выбор местной установки не сохранён")
	}
}

// При несовпадении сертификата не уходит ни один прикладной байт, включая
// код привязки. Без системной связки сетевых запросов тоже быть не должно.
func TestPairingFailClosed(t *testing.T) {
	p := newPeer(t)
	ctx := t.Context()
	m := testManager(t)
	m.load()
	m.vault = func(input string) (string, bool) {
		return "", false
	}
	m.request(ctx, Query{Kind: "preview", Text: p.payload})
	if result := m.request(ctx, Query{Kind: "pair"}); result.Error != "keyringUnavailable" {
		t.Fatal(result)
	}
	m.vault = func(input string) (string, bool) {
		return input, true
	}
	m.request(ctx, Query{Kind: "preview", Text: p.payload})
	m.pending.server.Pin = strings.Repeat("a", 64)
	result := m.request(ctx, Query{Kind: "pair"})
	if result.Error != "identityMismatch" || p.calls.Load() != 0 || m.current != 0 {
		t.Fatal(result)
	}
	if _, err := os.Stat(filepath.Join(m.dir, profileFile)); !os.IsNotExist(err) {
		t.Fatal("Неудачная попытка создала профиль")
	}
}

// Просроченный, отменённый и уже предъявленный код не должен доходить
// даже до связки ключей. Неудачная попытка тоже расходует подтверждение.
func TestPairingExpiry(t *testing.T) {
	p := newPeer(t)
	for _, step := range []string{"истечение", "отмена", "повтор"} {
		t.Run(step, func(t *testing.T) {
			m := testManager(t)
			ctx := t.Context()
			m.load()
			reads := 0
			m.vault = func(string) (string, bool) {
				reads++
				return "", false
			}
			previewed := time.Now()
			if reply := m.request(ctx, Query{Kind: "preview", Text: p.payload}); reply.Preview == "" {
				t.Fatal(reply)
			}
			switch step {
			case "истечение":
				if m.expires.Before(previewed.Add(10*time.Minute)) || time.Until(m.expires) > 10*time.Minute {
					t.Fatal("Срок привязки отличается от десяти минут", m.expires.Sub(previewed))
				}
				m.expires = time.Now().Add(-time.Nanosecond)
			case "отмена":
				m.request(ctx, Query{Kind: "cancel"})
			case "повтор":
				if reply := m.request(ctx, Query{Kind: "pair"}); reply.Error != "keyringUnavailable" {
					t.Fatal(reply)
				}
			}

			previous := reads
			if reply := m.request(ctx, Query{Kind: "pair"}); reply.Error != "pairExpired" || reads != previous {
				t.Fatal("Недействительный код привязки принят", reply)
			}
		})
	}
}

// Фоновый запрос проходит настоящий TLS с отдельным соединением и не меняет
// активный транспорт. Ответ машины, отключённой во время запроса, отбрасываем.
func TestBackgroundSummary(t *testing.T) {
	const path = "/api/factory/widget-summary"
	m := testManager(t)
	ctx := t.Context()
	p := newPeer(t)
	var sealed string
	m.vault = func(input string) (string, bool) {
		if input != "" {
			sealed = input
		}
		return sealed, true
	}

	m.load()
	m.request(ctx, Query{Kind: "preview", Text: p.payload})
	if result := m.request(ctx, Query{Kind: "pair"}); result.Error != "" {
		t.Fatal(result)
	}

	transport.Select(nil)
	Configure(m.dir, 0, m.vault)
	t.Cleanup(func() { Configure("", 0, nil) })
	if _, failure := ReadServerIdentity(ctx, m.dir+"-other"); failure != "profilesUnavailable" {
		t.Fatal("Путь к другому профилю принят для обновления")
	}
	identity, failure := ReadServerIdentity(ctx, m.dir)
	if failure != "" || string(identity) != `{"api":{"major":0,"minor":7}}` || transport.Valid(-1) {
		t.Fatal("Не прочитана версия API выбранного сервера", failure)
	}
	if _, failure := ReadSelected(ctx, m.dir, "", path, 4096); failure != "keyringUnavailable" {
		t.Fatal(failure)
	}
	data, failure := ReadSelected(ctx, m.dir, sealed, path, 4096)
	if failure != "" || !bytes.Contains(data, []byte(`"running":5`)) || transport.Valid(-1) {
		t.Fatal("Фоновая сводка потребовала активации профиля", failure)
	}
	p.revoked.Store(true)
	if data, failure := ReadServerIdentity(ctx, m.dir); len(data) != 0 || failure == "" {
		t.Fatal("После отзыва устройства получена версия API")
	}
	if data, failure := ReadSelected(ctx, m.dir, sealed, path, 4096); len(data) != 0 || failure == "" {
		t.Fatal("Сводка доступна после отзыва")
	}

	p.revoked.Store(false)
	p.mu.Lock()
	p.beforeSummary = func() {
		if err := saveProfiles(m.dir, profiles{Selected: disconnected}); err != nil {
			t.Error(err)
		}
	}
	p.mu.Unlock()
	data, failure = ReadSelected(ctx, m.dir, sealed, path, 4096)
	if failure != "noMachine" || len(data) != 0 {
		t.Fatal("Старая сводка опубликована после отключения")
	}
}
