package catalog

import (
	"context"
	"encoding/json"

	"grigdesk.local/tools/client/core/internal/directory"
	"grigdesk.local/tools/client/core/platform/events"
)

// Каталог и панель лимитов делят одно SSE-соединение, но у каждой
// подписки свой срок жизни и своя проекция событий для окна.
type ProviderFeed struct {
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

// SubscribeUpdates передаёт только сигнал перечитать реестр. События
// установки и смены профиля могут не содержать списка версий.
func SubscribeUpdates(port int) *ProviderFeed {
	return subscribe(port, "providers-update", func(event events.Event) []byte {
		if event.Name != "providers-update" {
			return nil
		}
		return []byte(`{"sync":true}`)
	})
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

// Next начинает с входа в поток. При повторном подключении окно
// сверяет снимок, даже если за время разрыва событий больше не было.
func (f *ProviderFeed) Next() []byte {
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
