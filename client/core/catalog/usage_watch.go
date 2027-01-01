package catalog

import (
	"context"
	"encoding/json"

	"grigdesk.local/tools/client/core/internal/directory"
	"grigdesk.local/tools/client/core/platform/connection"
	"grigdesk.local/tools/client/core/platform/events"
)

// Каталог и панель лимитов делят одно SSE-соединение, но у каждой
// подписки свой срок жизни и своя проекция событий для окна.
type ProviderFeed struct {
	first   func() []byte
	project func(events.Event) []byte
	ctx     context.Context
	cancel  context.CancelFunc
	stream  <-chan events.Event
	ready   <-chan struct{}
}

// SubscribeUsage оставляет одну подписку на подключение окна.
// После разрыва или переполнения очередь закрывается, и окно повторяет вход.
func SubscribeUsage(port int) *ProviderFeed {
	return subscribe(port, "providers-usage", usagePacket, "plugin-event", "state-change")
}

// SubscribeUpdates сразу подключает поток. Пока сервер готовит подтверждение,
// первым пакетом можно показать прежний список именно этой машины.
func SubscribeUpdates(port int) *ProviderFeed {
	feed := subscribe(port, "providers-update", func(event events.Event) []byte {
		return updatePacket(port, event)
	})
	feed.first = func() []byte {
		return previewPacket(port)
	}
	return feed
}

// Изменение доступа или установки отзывает стартовый снимок. Команды
// открытого чата зависят только от доступа, переименование их не меняет.
func updatePacket(port int, event events.Event) []byte {
	if event.Name != "providers-update" {
		return nil
	}
	var change struct{ Credentials, Installation string }
	if json.Unmarshal(event.Data, &change) != nil {
		return []byte(`{"sync":true}`)
	}
	access := validProviderID(change.Credentials)
	installed := validProviderID(change.Installation)
	if !access && !installed {
		return []byte(`{"sync":true}`)
	}
	connection.ClearPreview(port)
	if !access {
		return []byte(`{"sync":true,"installation":true}`)
	}
	data, _ := json.Marshal(struct {
		Sync          bool   `json:"sync"`
		AccessChanged string `json:"accessChanged"`
	}{true, change.Credentials})
	return data
}

// Хаб сигнализирует о готовности до первого снимка, чтобы между чтением
// реестра и подключением не потерять результат фоновой проверки.
func subscribe(port int, topic string, project func(events.Event) []byte, extra ...string) *ProviderFeed {
	ctx, cancel := context.WithCancel(context.Background())
	stream, ready := events.Shared.SubscribeReady(ctx, port, topic, extra...)
	return &ProviderFeed{
		ctx:     ctx,
		cancel:  cancel,
		stream:  stream,
		ready:   ready,
		project: project,
	}
}

// Обновления расширения не заменяют карту замеров. После изменения
// каталога окно повторно проверяет включение и размещение плагина.
func usagePacket(event events.Event) []byte {
	switch event.Name {
	case "providers-usage":
		return usageRows(event)
	case "plugin-event":
		return resetPacket(event.Data)
	case "state-change":
		var changed struct{ Plugins bool }
		if json.Unmarshal(event.Data, &changed) == nil && changed.Plugins {
			return []byte(`{"resetSync":true}`)
		}
	}
	return nil
}

// usageRows переводит полную карту снимков в строки оболочки. Служебные
// сведения аккаунта, команды и ссылки не покидают проекцию directory.ReadUsage.
// Событие без карты (например, чужой префикс) не создаёт пакет для окна.
func usageRows(event events.Event) []byte {
	var payload struct {
		Usage map[string]json.RawMessage `json:"usage"`
	}
	if json.Unmarshal(event.Data, &payload) != nil || payload.Usage == nil {
		return nil
	}

	rows := make(readings)
	for key, data := range payload.Usage {
		rows[key] = directory.ReadUsage(key, data)
	}

	data, err := json.Marshal(struct {
		Rows readings `json:"rows"`
	}{Rows: rows})
	if err != nil {
		return nil
	}
	return data
}

// Предварительные данные не поглощают подтверждение входа в поток.
// После каждого входа окно получает sync и сверяет данные с сервером.
func (f *ProviderFeed) Next() []byte {
	if f.first != nil && f.ctx.Err() == nil {
		first := f.first
		f.first = nil
		if data := first(); data != nil && f.ctx.Err() == nil {
			return data
		}
	}
	for f.ctx.Err() == nil {
		select {
		case <-f.ctx.Done():
			return []byte(`{"end":true}`)
		case <-f.ready:
			f.ready = nil
			return []byte(`{"sync":true}`)
		case event, open := <-f.stream:
			if !open {
				f.Stop()
				return []byte(`{"error":"offline"}`)
			}
			if data := f.project(event); data != nil {
				return data
			}
		}
	}
	return []byte(`{"end":true}`)
}

func (f *ProviderFeed) Stop() {
	f.cancel()
}
