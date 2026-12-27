// Package events раздаёт события одного подключения локальным подписчикам.
// Фильтрация конкретных объектов и интерпретация данных остаются в модулях.
package events

import (
	"bufio"
	"context"
	"io"
	"slices"
	"strings"
	"sync"
	"time"

	"grigdesk.local/tools/client/core/platform/transport"
)

type Event struct {
	Name string
	Data []byte
}

type connection struct {
	cancel    context.CancelFunc
	ready     chan struct{}
	listeners map[chan Event][]string
}

type Hub struct {
	mu    sync.Mutex
	ports map[int]*connection
	open  func(context.Context, int) (io.ReadCloser, string)
}

var Shared = &Hub{open: transport.OpenEvents, ports: make(map[int]*connection)}

// Subscribe запускает чтение при первой подписке на порт. Отмена последней
// освобождает соединение независимо от активности других серверов.
func (h *Hub) Subscribe(ctx context.Context, port int, prefix string) <-chan Event {
	stream, _ := h.SubscribeReady(ctx, port, prefix)
	return stream
}

// SubscribeReady позволяет читать начальный снимок только после входа в поток.
// Поздний подписчик получает уже закрытый ready, при ошибке закрывается только очередь.
// Несколько префиксов у одной очереди сохраняют порядок событий между темами.
func (h *Hub) SubscribeReady(ctx context.Context, port int, prefix string, extra ...string) (
	<-chan Event, <-chan struct{},
) {
	out := make(chan Event, 64)
	h.mu.Lock()
	defer h.mu.Unlock()
	c := h.ports[port]
	if c == nil {
		stream, cancel := context.WithCancel(context.Background())
		c = &connection{
			cancel:    cancel,
			ready:     make(chan struct{}),
			listeners: make(map[chan Event][]string),
		}
		h.ports[port] = c
		go h.listen(stream, port, c)
	}
	c.listeners[out] = append([]string{prefix}, extra...)
	context.AfterFunc(ctx, func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		if _, ok := c.listeners[out]; ok {
			delete(c.listeners, out)
			close(out)
			h.stopIfEmpty(port, c)
		}
	})
	return out, c.ready
}

// Вызывается под общей блокировкой. Завершение старого чтения не должно
// отключить уже открывшуюся новую сессию на том же порту.
func (h *Hub) stopIfEmpty(port int, c *connection) {
	if len(c.listeners) == 0 && h.ports[port] == c {
		delete(h.ports, port)
		c.cancel()
	}
}

// Переполнение очереди закрывает только медленную подписку. При переподключении
// модуль получает свежий снимок, остальные потребители продолжают чтение.
func (h *Hub) publish(port int, c *connection, event Event) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for out, prefixes := range c.listeners {
		if !slices.ContainsFunc(prefixes, func(prefix string) bool {
			return strings.HasPrefix(event.Name, prefix)
		}) {
			continue
		}
		select {
		case out <- event:
		default:
			delete(c.listeners, out)
			close(out)
		}
	}
	h.stopIfEmpty(port, c)
}

// Ошибка подключения и конец потока одинаково завершают подписки.
// Повтор определяет модуль с учётом срока операции и собственного состояния.
func (h *Hub) listen(ctx context.Context, port int, c *connection) {
	defer func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		for out := range c.listeners {
			delete(c.listeners, out)
			close(out)
		}
		h.stopIfEmpty(port, c)
	}()
	// Сервер шлёт heartbeat каждые 25 секунд. После сна соединение иногда
	// остаётся открытым без данных. Отмена освободит и ожидающий открытия HTTP.
	idle := time.AfterFunc(75*time.Second, c.cancel)
	defer idle.Stop()
	stream, failure := h.open(ctx, port)
	if failure != "" {
		return
	}
	defer stream.Close()
	close(c.ready)
	scan(stream, func(event Event) {
		idle.Reset(75 * time.Second)
		h.publish(port, c, event)
	})
}

// Сервер разделяет сообщения SSE пустой строкой. Ограничиваем суммарный размер
// данных одного события и сбрасываем имя перед следующим сообщением.
func scan(r io.Reader, emit func(Event)) {
	const maxBytes = 1 << 20
	lines := bufio.NewScanner(r)
	lines.Buffer(nil, maxBytes)
	var event Event
	for lines.Scan() {
		line := lines.Text()
		field, value, _ := strings.Cut(line, ":")
		value = strings.TrimPrefix(value, " ")
		switch {
		case line == "":
			if len(event.Data) > 0 {
				emit(event)
			}
			event = Event{}
		case field == "event":
			event.Name = value
		case field == "data":
			if len(event.Data)+len(value)+1 > maxBytes {
				return
			}
			if len(event.Data) > 0 {
				event.Data = append(event.Data, '\n')
			}
			event.Data = append(event.Data, value...)
		}
	}
}
