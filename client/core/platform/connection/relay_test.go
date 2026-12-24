package connection

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/tls"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"golang.org/x/net/dns/dnsmessage"

	"grigdesk.local/tools/client/core/platform/transport"
)

// Подменяем только DNS тестового процесса. В приглашении остаётся
// допустимое имя, а все соединения принимают два локальных слушателя.
func loopbackDNS(t *testing.T) {
	t.Helper()
	previous := net.DefaultResolver
	t.Cleanup(func() {
		net.DefaultResolver = previous
	})
	net.DefaultResolver = &net.Resolver{PreferGo: true}
	net.DefaultResolver.Dial = func(ctx context.Context, _, _ string) (net.Conn, error) {
		client, server := net.Pipe()
		go func() {
			defer server.Close()
			var n uint16
			if binary.Read(server, binary.BigEndian, &n) != nil {
				return
			}
			packet := make([]byte, n)
			var m dnsmessage.Message
			if _, err := io.ReadFull(server, packet); err != nil || m.Unpack(packet) != nil ||
				len(m.Questions) != 1 {
				return
			}
			q := m.Questions[0]
			m.Response = true
			m.RecursionAvailable = true
			if q.Type == dnsmessage.TypeA {
				m.Answers = []dnsmessage.Resource{{
					Header: dnsmessage.ResourceHeader{Name: q.Name, Class: q.Class, Type: q.Type},
					Body:   &dnsmessage.AResource{A: [4]byte{127, 0, 0, 1}},
				}}
			}
			data, _ := m.Pack()
			server.Write(append(binary.BigEndian.AppendUint16(nil, uint16(len(data))), data...))
		}()
		return client, nil
	}
}

func encodeInvite(t *testing.T, invite transport.Invitation) string {
	t.Helper()
	raw, err := json.Marshal(invite)
	if err != nil {
		t.Fatal(err)
	}
	return transport.InvitationPrefix + base64.RawURLEncoding.EncodeToString(raw)
}

type testRelay struct {
	t        *testing.T
	home     string
	token    string
	response relayResponse
	hellos   atomic.Int32
}

type relayResponse struct {
	delay   time.Duration
	refusal string
}

// VPS видит только своё приветствие и поток вложенного TLS. Намеренно
// запрашиваем сертификат клиента снаружи, чтобы заметить его утечку.
func (r *testRelay) bridge(raw net.Conn) {
	defer raw.Close()
	raw.SetDeadline(time.Now().Add(10*time.Second + r.response.delay))
	conn := raw.(*tls.Conn)
	line, err := bufio.NewReader(conn).ReadSlice('\n')
	if err != nil {
		return
	}
	if len(conn.ConnectionState().PeerCertificates) != 0 {
		r.t.Error("Сертификат устройства предъявлен ретранслятору")
	}
	r.hellos.Add(1)
	var hello struct {
		V                   int
		Role, Token, Target string
	}
	if json.Unmarshal(line, &hello) != nil || hello.V != 2 || hello.Role != "device" ||
		hello.Target != "client" || hello.Token != r.token {
		r.t.Error("Неверное приветствие v2")
		return
	}
	if r.response.refusal != "" {
		json.NewEncoder(conn).Encode(map[string]any{"ok": false, "error": r.response.refusal})
		return
	}
	home, err := net.Dial("tcp", r.home)
	if err != nil {
		return
	}
	defer home.Close()
	time.Sleep(r.response.delay)
	if _, err := io.WriteString(conn, "{\"ok\":true}\n"); err != nil {
		return
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		io.Copy(home, conn)
		home.Close()
	}()
	io.Copy(conn, home)
	conn.Close()
	<-done
}

// Разные сертификаты внешней и внутренней стороны позволяют поймать
// ошибочную проверку домашней машины по ключу VPS и обратную подмену.
func relayPeer(t *testing.T, p *peer, response relayResponse) (*testRelay, transport.Invitation) {
	t.Helper()
	m := routedClient(t)
	cert, reason := m.identity(true)
	if reason != "" {
		t.Fatal(reason)
	}
	listener, err := tls.Listen("tcp", "127.0.0.1:0", &tls.Config{
		MinVersion: tls.VersionTLS13, Certificates: []tls.Certificate{cert}, ClientAuth: tls.RequestClientCert,
	})
	if err != nil {
		t.Fatal(err)
	}
	r := &testRelay{t: t, home: p.Listener.Addr().String(), token: strings.Repeat("A", 43), response: response}
	var group sync.WaitGroup
	group.Go(func() {
		for {
			raw, err := listener.Accept()
			if err != nil {
				return
			}
			group.Go(func() {
				r.bridge(raw)
			})
		}
	})
	t.Cleanup(func() {
		transport.Select(nil)
		listener.Close()
		group.Wait()
	})
	digest := sha256.Sum256(cert.Certificate[0])
	invite := transport.Invitation{Version: 2}
	invite.Server.Name = "Дом"
	invite.Server.Fp = p.pin
	invite.Pair.Code = p.code
	invite.Pair.Exp = time.Now().Add(10 * time.Minute).UnixMilli()
	invite.Direct = []transport.Address{}
	invite.Relay = &transport.Relay{
		Address:  transport.Address{Host: "relay.test", Port: listener.Addr().(*net.TCPAddr).Port},
		Protocol: 2, Pin: hex.EncodeToString(digest[:]), Token: r.token, Name: "VPS", ID: "r123456789abcdef0",
	}
	p.URL = "https://" + invite.Relay.String()
	return r, invite
}

// Повторяем рабочие запросы, события и терминал через пару TLS-соединений,
// затем в новом экземпляре клиента восстанавливаем выбор без одноразового кода.
func TestRelayPairAndReconnect(t *testing.T) {
	loopbackDNS(t)
	p := newPeer(t)
	r, invite := relayPeer(t, p, relayResponse{})
	m := routedClient(t)
	ctx := t.Context()
	payload := encodeInvite(t, invite)
	result := m.request(ctx, Query{Kind: "preview", Text: payload})
	if result.Relay != invite.Relay.String() || result.Computer != "Дом" || r.hellos.Load() != 0 {
		t.Fatal("Проблема предпросмотра", result.Error)
	}
	result = m.request(ctx, Query{Kind: "pair"})
	if result.Error != "" || result.Port != -1 || r.hellos.Load() != 2 || p.calls.Load() != 2 {
		t.Fatal("Ошибка привязки через VPS", result.Error, r.hellos.Load(), p.calls.Load())
	}
	snapshot, _ := json.Marshal(result)
	if transport.Host(result.Port) != "" || !result.Computers[len(result.Computers)-1].RelayOnly {
		t.Fatal("Для стенда и прямой привязки нельзя использовать адрес VPS")
	}
	file, err := os.ReadFile(filepath.Join(m.dir, profileFile))
	if err != nil {
		t.Fatal(err)
	}
	for _, secret := range []string{p.code, r.token, payload} {
		if bytes.Contains(snapshot, []byte(secret)) || bytes.Contains(file, []byte(secret)) {
			t.Error("Секрет попал в профиль или модель окна")
		}
	}
	checkRemoteRequests(t)
	checkRemoteModules(t)
	next := testManager(t)
	next.dir, next.vault = m.dir, m.vault
	saved := next.load()
	reopened := next.request(ctx, Query{Kind: "connect", Target: saved.Target})
	if reopened.Error != "" || reopened.Port != -1 || !reopened.Computers[len(reopened.Computers)-1].RelayOnly {
		t.Fatal("Не восстановлен маршрут", reopened.Error)
	}
	p.revoked.Store(true)
	if next.ping(ctx).Error != "revoked" {
		t.Fatal("Отзыв устройства не замечен")
	}
}

// Ни один отказ при проверке двух уровней TLS не должен раскрыть
// одноразовый код или изменить текущую машину клиента.
func TestRelayChecksBeforePair(t *testing.T) {
	loopbackDNS(t)
	p := newPeer(t)
	r, invite := relayPeer(t, p, relayResponse{})
	m := routedClient(t)
	check := func(expected string, sent int32) {
		t.Helper()
		m.request(t.Context(), Query{Kind: "preview", Text: encodeInvite(t, invite)})
		reply := m.request(t.Context(), Query{Kind: "pair"})
		if reply.Error != expected || p.calls.Load() != 0 || r.hellos.Load() != sent || m.current != 0 {
			t.Fatalf("Ожидался отказ %s, получен %s", expected, reply.Error)
		}
	}
	original := invite.Relay.Pin
	invite.Relay.Pin = strings.Repeat("0", 64)
	check("relayIdentity", 0)
	invite.Relay.Pin = original
	invite.Server.Fp = strings.Repeat("1", 64)
	check("identityMismatch", 1)
}

// Подключение ждёт медленный ACK один раз, а привязка ждёт его
// отдельно для передачи кода и для проверки нового доступа.
func TestRelaySlowACK(t *testing.T) {
	loopbackDNS(t)
	for _, kind := range []string{"connect", "pair"} {
		t.Run(kind, func(t *testing.T) {
			p := newPeer(t)
			r, invite := relayPeer(t, p, relayResponse{delay: 13 * time.Second})
			m := routedClient(t)
			query := Query{Kind: kind}
			var want int32 = 2
			if kind == "connect" {
				cert, failure := m.identity(true)
				if failure != "" {
					t.Fatal(failure)
				}
				routes := &transport.Routes{Direct: invite.Direct, Relay: invite.Relay}
				saved := profile{Server: routes.Primary(p.pin), Name: invite.Server.Name}
				if err := saved.seal(cert, routes); err != nil {
					t.Fatal(err)
				}
				m.saved.Remotes = []profile{saved}
				p.paired.Store(true)
				query.Target = -1
				want = 1
			} else {
				reply := m.request(t.Context(), Query{Kind: "preview", Text: encodeInvite(t, invite)})
				if reply.Preview == "" {
					t.Fatal("Приглашение не принято", reply.Error)
				}
			}

			ctx, cancel := context.WithTimeout(t.Context(), Timeout(query))
			defer cancel()
			got := m.request(ctx, query)
			if got.Error != "" || got.Port != -1 || r.hellos.Load() != want || p.calls.Load() != want {
				t.Fatalf("Подключение не завершилось: ответ %+v, hello %d, запросов %d, ожидалось %d",
					got, r.hellos.Load(), p.calls.Load(), want)
			}
		})
	}
}

// Ответ VPS распознаётся до вложенного TLS. При любом отказе
// отправляем одно приветствие и не передаём домашней машине код.
func TestRelayRefusals(t *testing.T) {
	loopbackDNS(t)
	for _, tc := range []struct{ code, want string }{
		{"bad_version", "relayRefused"},
		{"bad_hello", "relayRefused"},
		{"client_unavailable", "relayRefused"},
		{"unauthorized", "relayRefused"},
		{"brain_offline", "offline"},
		{"brain_timeout", "offline"},
		{"busy", "offline"},
		{"unknown_id", "offline"},
	} {
		t.Run(tc.code, func(t *testing.T) {
			p := newPeer(t)
			r, invite := relayPeer(t, p, relayResponse{refusal: tc.code})
			m := routedClient(t)
			m.request(t.Context(), Query{Kind: "preview", Text: encodeInvite(t, invite)})
			got := m.request(t.Context(), Query{Kind: "pair"})
			if got.Error != tc.want || r.hellos.Load() != 1 || p.calls.Load() != 0 {
				t.Fatalf("Получен %q вместо %q, hello %d, запросов %d",
					got.Error, tc.want, r.hellos.Load(), p.calls.Load())
			}
		})
	}
}

// Прямое соединение предпочтительно. Недоступный адрес разрешает запасной
// маршрут, но при неверном пине нельзя продолжать даже через доверенный VPS.
func TestMixedRoutes(t *testing.T) {
	loopbackDNS(t)
	for _, mode := range []string{"direct", "offline", "wrong pin"} {
		t.Run(mode, func(t *testing.T) {
			p := newPeer(t)
			r, invite := relayPeer(t, p, relayResponse{})
			m := routedClient(t)
			port := p.Listener.Addr().(*net.TCPAddr).Port
			if mode == "offline" {
				unused, err := net.Listen("tcp4", "127.0.0.1:0")
				if err != nil {
					t.Fatal(err)
				}
				port = unused.Addr().(*net.TCPAddr).Port
				unused.Close()
			}
			if mode == "wrong pin" {
				invite.Server.Fp = strings.Repeat("c", 64)
			}
			invite.Direct = []transport.Address{{Host: "home.test", Port: port}}
			p.URL = "https://" + invite.Direct[0].String()
			got := m.request(t.Context(), Query{Kind: "preview", Text: encodeInvite(t, invite)})
			if got.Preview != invite.Direct[0].String() || got.Relay != invite.Relay.String() ||
				len(got.Direct) != 1 || got.Direct[0] != got.Preview {
				t.Fatal("Потерян один из маршрутов")
			}
			reply := m.request(t.Context(), Query{Kind: "pair"})
			if mode == "wrong pin" {
				if reply.Error != "identityMismatch" || r.hellos.Load() != 0 || p.calls.Load() != 0 {
					t.Fatal("После ошибки сертификата не остановлен вход")
				}
				return
			}
			if reply.Error != "" || (mode == "offline") != (r.hellos.Load() == 2) {
				t.Fatal("Ошибочный выбор маршрута", reply.Error)
			}
			current := reply.Computers[len(reply.Computers)-1]
			if current.RelayOnly || current.Address != invite.Direct[0].String() {
				t.Fatal("Адрес прямого входа заменён адресом VPS")
			}
		})
	}
}
