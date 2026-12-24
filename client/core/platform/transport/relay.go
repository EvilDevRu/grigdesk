package transport

import (
	"bufio"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"net"
	"time"

	"golang.org/x/net/websocket"
)

const (
	directRouteTimeout    = 3 * time.Second
	relayConnectTimeout   = 3 * time.Second
	relayHandshakeTimeout = 5 * time.Second
	relayHelloTimeout     = 5 * time.Second
	relayACKTimeout       = 65 * time.Second

	// RoutedDialTimeout вмещает перебор прямых адресов и все стадии
	// установления канала через VPS, включая два рукопожатия TLS.
	RoutedDialTimeout = directRouteTimeout + relayConnectTimeout +
		2*relayHandshakeTimeout + relayHelloTimeout + relayACKTimeout
)

var (
	errRelayIdentity = errors.New("relayIdentity")
	errRelayRefused  = errors.New("relayRefused")
	errRoute         = errors.New("offline")
)

// Выбираем путь до передачи кода или запроса. При нескольких адресах
// оставляем время на резервный путь, ошибку проверки пина не обходим.
func (r Routes) dialer(home *tls.Config) func(context.Context, string, string) (net.Conn, error) {
	return func(ctx context.Context, network, _ string) (net.Conn, error) {
		timeout := 5 * time.Second
		if r.Relay != nil || len(r.Direct) > 1 {
			timeout = directRouteTimeout / time.Duration(max(1, len(r.Direct)))
		}
		for _, addr := range r.Direct {
			attempt, stop := context.WithTimeout(ctx, timeout)
			direct := tls.Dialer{Config: home}
			conn, err := direct.DialContext(attempt, network, addr.String())
			stop()
			if err == nil || errors.Is(err, errFingerprint) {
				return conn, err
			}
		}
		if r.Relay == nil {
			return nil, errRoute
		}
		tunnel, err := r.Relay.open(ctx, network)
		if err != nil {
			return nil, err
		}
		return handshake(ctx, tunnel, home)
	}
}

// Проверяем узел ещё до возврата соединения HTTP или WebSocket.
// При отказе освобождаем и вложенное, и внешнее соединение.
func handshake(ctx context.Context, raw net.Conn, settings *tls.Config) (net.Conn, error) {
	ctx, cancel := context.WithTimeout(ctx, relayHandshakeTimeout)
	defer cancel()
	conn := tls.Client(raw, settings)
	if err := conn.HandshakeContext(ctx); err != nil {
		raw.Close()
		return nil, err
	}
	return conn, nil
}

// Сначала подтверждаем VPS без клиентского сертификата. Срок и отмена
// распространяются на ожидание канала, но не остаются на рабочем сокете.
func (r *Relay) open(ctx context.Context, network string) (net.Conn, error) {
	dial := net.Dialer{Timeout: relayConnectTimeout}
	raw, err := dial.DialContext(ctx, network, r.String())
	if err != nil {
		return nil, err
	}
	outer, err := handshake(ctx, raw, pinnedTLS(r.Pin))
	if errors.Is(err, errFingerprint) {
		return nil, errRelayIdentity
	}
	if err != nil {
		return nil, err
	}
	stop := context.AfterFunc(ctx, func() {
		raw.Close()
	})
	err = r.identify(outer)
	if !stop() || err != nil {
		raw.Close()
		if err != nil {
			return nil, err
		}
		return nil, ctx.Err()
	}
	if err := raw.SetDeadline(time.Time{}); err != nil {
		raw.Close()
		return nil, err
	}
	return outer, nil
}

// На канале v2 ретранслятор принимает только токен роли device.
// Следующий обмен начинает сам клиент, лишние данные до него запрещены.
func (r *Relay) identify(conn net.Conn) error {
	hello := map[string]any{
		"role":   "device",
		"v":      2,
		"target": "client",
		"token":  r.Token,
	}
	if err := conn.SetWriteDeadline(time.Now().Add(relayHelloTimeout)); err != nil {
		return err
	}
	if err := json.NewEncoder(conn).Encode(hello); err != nil {
		return err
	}

	if err := conn.SetReadDeadline(time.Now().Add(relayACKTimeout)); err != nil {
		return err
	}
	reader := bufio.NewReaderSize(conn, 2049)
	line, err := reader.ReadSlice('\n')
	var reply struct {
		OK    bool
		Error string
	}
	if err != nil || reader.Buffered() != 0 || json.Unmarshal(line, &reply) != nil {
		return errRoute
	}
	switch reply.Error {
	case "unauthorized", "client_unavailable", "bad_version", "bad_hello":
		return errRelayRefused
	}
	if !reply.OK || reply.Error != "" {
		return errRoute
	}
	return nil
}

// Обновление WebSocket идёт по тому же вложенному TLS, что и /hello.
// Встроенный DialContext иначе попытался бы открыть VPS как HTTP-сервер.
func (e endpoint) routedSocket(ctx context.Context, cfg *websocket.Config) *websocket.Conn {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	conn, err := e.dial(ctx, "tcp", cfg.Location.Host)
	if err != nil {
		return nil
	}
	stop := context.AfterFunc(ctx, func() {
		conn.Close()
	})
	socket, err := websocket.NewClient(cfg, conn)
	if !stop() || err != nil {
		conn.Close()
		return nil
	}
	return socket
}
