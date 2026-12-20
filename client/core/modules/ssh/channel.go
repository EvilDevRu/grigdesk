package ssh

import (
	"context"
	"io"
	"slices"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"golang.org/x/net/websocket"

	"grigdesk.local/tools/client/core/platform/events"
	"grigdesk.local/tools/client/core/platform/transport"
)

type frame struct {
	Type string `json:"t"`
	Data string `json:"d,omitempty"`
	Cols int    `json:"cols,omitempty"`
	Rows int    `json:"rows,omitempty"`
}

type stream interface {
	io.Reader
	send(frame) error
	interrupt()
}

type socket struct{ *websocket.Conn }

func (s socket) send(f frame) error {
	if err := s.SetWriteDeadline(time.Now().Add(5 * time.Second)); err != nil {
		return err
	}
	return websocket.JSON.Send(s.Conn, f)
}

// Выход из чтения не зависит от того, успел ли удалённый процесс
// отправить новые данные. Закрывается только присоединение к терминалу.
func (s socket) interrupt() {
	s.SetDeadline(time.Now())
	s.Close()
}

type Channel struct {
	port    int
	id      string
	ctx     context.Context
	stop    context.CancelFunc
	output  stream
	online  atomic.Bool
	queue   chan frame
	chunks  chan []byte
	rest    []byte
	changes <-chan events.Event
}

// Новый объект всегда получает собственную очередь. При разрыве связи
// невыполненный ввод никогда не переходит к следующей попытке подключения.
func NewChannel(port int, id string) *Channel {
	if port < 0 || port > 65535 || !validID.MatchString(id) {
		return nil
	}
	ctx, cancel := context.WithCancel(context.Background())
	return &Channel{
		port:   port,
		id:     id,
		ctx:    ctx,
		stop:   cancel,
		queue:  make(chan frame, 128),
		chunks: make(chan []byte),
	}
}

// Открытие и последовательные чтения выполняет один потребитель вне UI.
// Отмена остаётся возможной во время входа и ожидания первого байта.
func (c *Channel) connect() bool {
	if c.port == 0 {
		c.output = sample.attach(c.id)
	} else {
		ctx, cancel := context.WithTimeout(c.ctx, 10*time.Second)
		defer cancel()
		ws := transport.OpenSocket(ctx, c.port, sessions+"/"+c.id+"/terminal")
		if ws != nil {
			c.output = socket{ws}
			c.changes = events.Shared.Subscribe(c.ctx, c.port, "ssh-sessions")
		}
	}
	if c.output == nil {
		return false
	}
	context.AfterFunc(c.ctx, c.output.interrupt)
	c.online.Store(true)
	go c.receive()
	go c.write()
	return c.ctx.Err() == nil
}

// Только один фрагмент ожидает передачи в Qt. Отдельное чтение позволяет
// принять событие об отзыве доступа, даже когда оболочка молчит.
func (c *Channel) receive() {
	defer close(c.chunks)
	buf := make([]byte, 32<<10)
	for {
		n, err := c.output.Read(buf)
		if n > 0 {
			select {
			case c.chunks <- slices.Clone(buf[:n]):
			case <-c.ctx.Done():
				return
			}
		}
		if err != nil {
			return
		}
	}
}

// Первый ноль означает готовность, положительное число — размер вывода.
// Минус один означает разрыв, минус два просит перечитать снимок сессий.
func (c *Channel) Read(buf []byte) int {
	if len(buf) == 0 || c.ctx.Err() != nil {
		return -1
	}
	if c.output == nil {
		if !c.connect() {
			c.Stop()
			return -1
		}
		return 0
	}

	for len(c.rest) == 0 {
		select {
		case <-c.ctx.Done():
			return -1
		case chunk, ok := <-c.chunks:
			if !ok {
				c.Stop()
				return -1
			}
			c.rest = chunk
		case event, ok := <-c.changes:
			if !ok {
				c.changes = nil
			} else if event.Name == "ssh-sessions" {
				return -2
			}
		}
	}
	n := copy(buf, c.rest)
	c.rest = c.rest[n:]
	return n
}

// В очередь попадают только отдельные события ввода и размера.
// При перегрузке разрываем канал, чтобы не выполнить неполную строку.
func (c *Channel) enqueue(f frame) bool {
	if !c.online.Load() || c.ctx.Err() != nil {
		return false
	}
	select {
	case c.queue <- f:
		return true
	default:
		c.Stop()
		return false
	}
}

// Входная строка уже закодирована эмулятором. В очередь принимаем
// только целый фрагмент, который JSON передаст без подмены символов.
func (c *Channel) Input(text string) bool {
	return text != "" && len(text) <= 64<<10 && utf8.ValidString(text) &&
		c.enqueue(frame{Type: "in", Data: text})
}

// Границы совпадают с сеткой Qt, размер задаётся в знакоместах.
// Отправка через общую очередь сохраняет порядок относительно ввода.
func (c *Channel) Resize(cols, rows int) bool {
	return cols >= 2 && cols <= 512 && rows >= 2 && rows <= 256 &&
		c.enqueue(frame{Type: "resize", Cols: cols, Rows: rows})
}

// Один писатель сохраняет взаимный порядок изменения окна и ввода.
// Сетевые задержки не блокируют отрисовку, сбой не вызывает повтор записи.
func (c *Channel) write() {
	for {
		select {
		case <-c.ctx.Done():
			return
		case f := <-c.queue:
			if c.ctx.Err() != nil || c.output.send(f) != nil {
				c.Stop()
				return
			}
		}
	}
}

func (c *Channel) Stop() {
	c.stop()
}
