package docker

import (
	"context"
	"encoding/json"
	"strconv"
	"time"

	"golang.org/x/net/websocket"

	"grigdesk.local/tools/client/core/platform/transport"
)

const maxWatch = 40

type feedQuery struct {
	Module   string
	Kind     string
	ID       string
	IDs      []string
	Interval int
}

type point struct {
	CPU    float64 `json:"cpuPercent"`
	Memory int64   `json:"memoryUsed"`
}

type snapshot struct {
	At    int64            `json:"at"`
	Items map[string]point `json:"items"`
}

type packet struct {
	Samples []snapshot `json:"samples,omitempty"`
	Lines   []line     `json:"lines,omitempty"`
	Error   string     `json:"error,omitempty"`
	End     bool       `json:"end,omitempty"`
}

type Feed struct {
	ctx     context.Context
	cancel  context.CancelFunc
	port    int
	query   feedQuery
	socket  *websocket.Conn
	pending fragments
	sent    bool
}

// У подписки нет произвольного пути или тела команды. Перечень контейнеров
// ограничен до подключения, размер совпадает с ограничением сервера.
func Subscribe(port int, data []byte) *Feed {
	var q feedQuery
	if !transport.Valid(port) || json.Unmarshal(data, &q) != nil || q.Module != "docker" {
		return nil
	}
	switch q.Kind {
	case "stats":
		if q.Interval < 1 || q.Interval > 60 || len(q.IDs) < 1 || len(q.IDs) > maxWatch {
			return nil
		}
		seen := make(map[string]bool)
		for _, id := range q.IDs {
			if !objectID.MatchString(id) || seen[id] {
				return nil
			}
			seen[id] = true
		}
	case "logs":
		if !objectID.MatchString(q.ID) {
			return nil
		}
	default:
		return nil
	}
	ctx, cancel := context.WithCancel(context.Background())
	return &Feed{
		ctx:     ctx,
		cancel:  cancel,
		port:    port,
		query:   q,
		pending: make(fragments),
	}
}

// Долгое чтение прерывается и при молчащем контейнере. Ограничение входного
// кадра не даёт зависнуть на неограниченной строке до разбора сообщения.
func (f *Feed) connect() bool {
	q := f.query
	path := "logs?id=" + q.ID + "&timestamps=1"
	if q.Kind == "stats" {
		path = "stats?interval=" + strconv.Itoa(q.Interval)
	}
	ctx, cancel := context.WithTimeout(f.ctx, 10*time.Second)
	defer cancel()
	ws := transport.OpenSocket(ctx, f.port, prefix+path)
	if ws == nil {
		return false
	}
	f.socket = ws
	ws.MaxPayloadBytes = 2 << 20
	context.AfterFunc(f.ctx, func() {
		ws.SetDeadline(time.Now())
		ws.Close()
	})
	if q.Kind == "stats" {
		if ws.SetWriteDeadline(time.Now().Add(5*time.Second)) != nil {
			return false
		}
		return websocket.JSON.Send(ws, map[string]any{
			"t":   "watch",
			"ids": q.IDs,
		}) == nil
	}
	return true
}

// Отсутствие одного значения означает пропуск. Настоящие нулевые
// показания сохраняются, лимит памяти для построения графика не нужен.
type reading struct {
	CPU    *float64 `json:"cpuPercent"`
	Memory *int64   `json:"memoryUsed"`
}

type frame struct {
	T     string
	At    time.Time
	Items map[string]reading
	Lines []chunk
}

// Кадры статистики не могут добавить неподписанный контейнер. Если демон
// пропустил контейнер, клиент покажет пробел вместо нулевого замера.
func (f *Feed) stats(data frame) packet {
	if data.T != "stats" || data.At.IsZero() || data.Items == nil {
		return packet{Error: "invalid"}
	}
	items := make(map[string]point)
	for _, id := range f.query.IDs {
		p := data.Items[id]
		if p.CPU != nil && p.Memory != nil && *p.CPU >= 0 && *p.Memory >= 0 {
			items[id] = point{
				CPU:    *p.CPU,
				Memory: *p.Memory,
			}
		}
	}
	return packet{Samples: []snapshot{{
		At:    data.At.UnixMilli(),
		Items: items,
	}}}
}

// Отдельный пустой пакет завершает ожидание подключения к журналу.
// У работающего контейнера может долго не быть ни одной строки.
func (f *Feed) receive() packet {
	if f.ctx.Err() != nil {
		return packet{End: true}
	}
	if f.port == 0 {
		return f.demo()
	}
	if f.socket == nil {
		if !f.connect() {
			return packet{Error: "offline"}
		}
		if f.query.Kind == "logs" {
			return packet{}
		}
	}

	var data frame
	if f.query.Kind == "stats" {
		// У журнала пауза нормальна, статистика же должна обновляться регулярно.
		wait := time.Duration(f.query.Interval*3+15) * time.Second
		f.socket.SetReadDeadline(time.Now().Add(wait))
	}
	if websocket.JSON.Receive(f.socket, &data) != nil || data.T == "error" {
		return packet{
			Error: "dockerStream",
			Lines: f.pending.flush(),
		}
	}
	if f.query.Kind == "stats" {
		return f.stats(data)
	}
	switch data.T {
	case "end":
		return packet{
			End:   true,
			Lines: f.pending.flush(),
		}
	case "log":
		return f.pending.append(data.Lines)
	default:
		return packet{Error: "invalid"}
	}
}

// Одному вызову Qt соответствует не более одного пакета. Следующий вызов
// возможен после обработки текущего. Stop разрешён из другого потока.
func (f *Feed) Next() []byte {
	data := f.receive()
	if data.End || data.Error != "" {
		f.Stop()
	}
	result, _ := json.Marshal(data)
	return result
}

func (f *Feed) Stop() {
	f.cancel()
}
