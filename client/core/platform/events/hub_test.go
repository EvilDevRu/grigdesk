package events

import (
	"context"
	"io"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
)

// Ожидание ограничено и для доставки, и для закрытия очереди.
// Зависшая подписка не блокирует завершение всего набора тестов.
func expect(t *testing.T, queue <-chan Event, name string) {
	t.Helper()
	select {
	case got, open := <-queue:
		if open != (name != "") || got.Name != name {
			t.Fatalf("ожидали %q, получили %q, открыт %t", name, got.Name, open)
		}
	case <-time.After(2 * time.Second):
		t.Fatalf("не дождались %q", name)
	}
}

// Два потребителя на одном порту используют один поток с разными префиксами.
// Отмена первого оставляет второго на связи, отмена последнего закрывает поток.
func TestSharedStream(t *testing.T) {
	reader, writer := io.Pipe()
	defer writer.Close()
	stopped := make(chan struct{})
	var calls atomic.Int32
	hub := Hub{ports: make(map[int]*connection)}
	hub.open = func(ctx context.Context, port int) (io.ReadCloser, string) {
		if calls.Add(1) != 1 || port != 9000 {
			return nil, "invalid"
		}
		context.AfterFunc(ctx, func() {
			reader.Close()
			close(stopped)
		})
		return reader, ""
	}
	one, cancelOne := context.WithCancel(context.Background())
	defer cancelOne()
	two, cancelTwo := context.WithCancel(context.Background())
	defer cancelTwo()
	chat := hub.Subscribe(one, 9000, "chat-")
	board := hub.Subscribe(two, 9000, "board-")
	go func() {
		io.WriteString(writer, "event: board-read\ndata: 1\n\nevent: chat-step\ndata: 2\n\n")
	}()
	expect(t, chat, "chat-step")
	expect(t, board, "board-read")
	cancelOne()
	expect(t, chat, "")
	go io.WriteString(writer, "event: board-next\ndata: 3\n\n")
	expect(t, board, "board-next")
	cancelTwo()
	expect(t, board, "")
	select {
	case <-stopped:
		if calls.Load() != 1 {
			t.Fatal(calls.Load())
		}
	case <-time.After(2 * time.Second):
		t.Fatal("Последний подписчик ушёл, поток остался")
	}
}

// Отстающий потребитель должен получить закрытие своей очереди. Соседние
// подписки продолжают получать следующие данные без повторного подключения.
func TestOverflow(t *testing.T) {
	slow := make(chan Event, 1)
	fast := make(chan Event, 1)
	c := &connection{listeners: map[chan Event][]string{slow: {""}, fast: {""}}}
	hub := Hub{ports: map[int]*connection{1: c}}
	for _, name := range []string{"a", "b", "c"} {
		hub.publish(1, c, Event{Name: name})
		expect(t, fast, name)
	}
	expect(t, slow, "a")
	expect(t, slow, "")
}

// Служебные строки не входят в данные. Ограничение относится к событию целиком,
// а имя предыдущей записи не переносится на следующую.
func TestFrames(t *testing.T) {
	data := ": heartbeat\r\nevent: a\r\ndata: first\r\ndata: second\r\n\r\ndata: next\n\n"
	line := "data: " + strings.Repeat("x", 1<<19) + "\n"
	var all []Event
	scan(strings.NewReader(data+line+line+"\n"), func(e Event) { all = append(all, e) })
	if len(all) != 2 || all[0].Name != "a" || string(all[0].Data) != "first\nsecond" ||
		all[1].Name != "" || string(all[1].Data) != "next" {
		t.Fatalf("Некорректный разбор %d событий", len(all))
	}
}

// Сверка после подписки должна начинаться, когда открыто HTTP-соединение,
// в том числе если очередь чата появилась позже уже работающей доски.
func TestSnapshotAfterSubscribe(t *testing.T) {
	reader, writer := io.Pipe()
	defer writer.Close()
	open := make(chan struct{})
	hub := Hub{ports: make(map[int]*connection)}
	hub.open = func(ctx context.Context, port int) (io.ReadCloser, string) {
		context.AfterFunc(ctx, func() {
			reader.Close()
		})
		select {
		case <-ctx.Done():
			return nil, "offline"
		case <-open:
			return reader, ""
		}
	}
	first, ready := hub.SubscribeReady(t.Context(), 1, "chat-")
	select {
	case <-ready:
		t.Fatal("Поток ещё не открыт")
	default:
	}
	close(open)
	select {
	case <-ready:
	case <-time.After(time.Second):
		t.Fatal("Поток не подтвердил подключение")
	}
	second, late := hub.SubscribeReady(t.Context(), 1, "chat-")
	if late != ready {
		t.Fatal("Новый подписчик не получил готовность открытого соединения")
	}
	go io.WriteString(writer, "event: chat-store\ndata: {}\n\n")
	expect(t, first, "chat-store")
	expect(t, second, "chat-store")
}

// Время внутри теста виртуальное. Служебный пакет поддерживает даже
// отфильтрованную подписку, а долгое молчание должно завершить её чтение.
func TestSilentStream(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		reader, writer := io.Pipe()
		defer writer.Close()
		hub := Hub{ports: make(map[int]*connection)}
		hub.open = func(ctx context.Context, port int) (io.ReadCloser, string) {
			context.AfterFunc(ctx, func() {
				reader.Close()
			})
			return reader, ""
		}

		stream, ready := hub.SubscribeReady(t.Context(), 1, "chat-")
		<-ready
		time.Sleep(60 * time.Second)
		if _, err := io.WriteString(writer, "event: heartbeat\ndata: {}\n\n"); err != nil {
			t.Fatal(err)
		}
		synctest.Wait()
		time.Sleep(60 * time.Second)
		select {
		case <-stream:
			t.Fatal("Поток закрылся после heartbeat или пропустил его в очередь чата")
		default:
		}

		time.Sleep(16 * time.Second)
		synctest.Wait()
		expect(t, stream, "")
	})
}

// Подписка панели лимитов получает разные темы в порядке публикации.
// Перекрывающиеся префиксы не должны дублировать пакет.
func TestPanelTopics(t *testing.T) {
	reader, writer := io.Pipe()
	defer writer.Close()
	hub := Hub{ports: make(map[int]*connection)}
	hub.open = func(ctx context.Context, port int) (io.ReadCloser, string) {
		return reader, ""
	}
	queue, ready := hub.SubscribeReady(t.Context(), 1, "providers-usage", "plugin-", "plugin-event")
	<-ready
	go io.WriteString(writer, "event: chat-step\ndata: 1\n\nevent: plugin-event\ndata: 2\n\n"+
		"event: providers-usage\ndata: 3\n\n")
	expect(t, queue, "plugin-event")
	expect(t, queue, "providers-usage")
}
