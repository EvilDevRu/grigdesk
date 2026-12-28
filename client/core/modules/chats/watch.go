package chats

import (
	"context"
	"encoding/json"

	"grigdesk.local/tools/client/core/internal/chat"
	"grigdesk.local/tools/client/core/platform/events"
)

type Feed struct {
	ctx    context.Context
	cancel context.CancelFunc
	stream <-chan events.Event
	ready  <-chan struct{}
}

type change struct {
	ID             string `json:"id,omitempty"`
	Requests       bool   `json:"requests,omitempty"`
	Revision       int64  `json:"revision,omitempty"`
	History        bool   `json:"history,omitempty"`
	CommandCatalog bool   `json:"commandCatalog,omitempty"`
	Activity       bool   `json:"activity,omitempty"`
	Started        bool   `json:"started,omitempty"`
	Gone           bool   `json:"gone,omitempty"`
}

// Subscribe оставляет одну подписку между чтениями пакетов. Она разделяет
// соединение с прогрессом своего хода и не зависит от того, кто начал разговор.
func Subscribe(port int) *Feed {
	ctx, cancel := context.WithCancel(context.Background())
	stream, ready := events.Shared.SubscribeReady(ctx, port, "chat-", "ssh-permission")
	return &Feed{ctx: ctx, cancel: cancel, stream: stream, ready: ready}
}

// Событие только помечает устаревшие данные. Не передаём в окно заголовки,
// текст, поля исполнителя и чужие шаги в обход публичной проекции истории.
func changed(event events.Event) change {
	switch event.Name {
	case "chat-permission", "chat-question", "chat-permission-done", "ssh-permission":
		// Завершение содержит только pid. Полный состав очереди и версию
		// каждого запроса читаем с сервера, в том числе для соседних чатов.
		return change{Requests: true}
	case "chat-store":
		var data struct {
			ID   string
			Gone bool
			Head *struct {
				ID       string
				Revision int64
			}
		}
		if json.Unmarshal(event.Data, &data) != nil || !chat.ValidID(data.ID) {
			return change{}
		}
		c := change{ID: data.ID, History: true, Gone: data.Gone}
		if data.Head != nil && data.Head.ID == data.ID && data.Head.Revision > 0 {
			c.Revision = data.Head.Revision
		}
		return c
	case "chat-command-catalog":
		var data struct{ ChatKey string }
		if json.Unmarshal(event.Data, &data) != nil || !chat.ValidID(data.ChatKey) {
			return change{}
		}
		return change{ID: data.ChatKey, CommandCatalog: true}
	case "chat-turn-start", "chat-queued", "chat-done", "chat-in-turn":
		var data struct{ ChatKey, Kind string }
		if json.Unmarshal(event.Data, &data) != nil || !chat.ValidID(data.ChatKey) {
			return change{}
		}
		if event.Name == "chat-in-turn" && data.Kind != "ready" {
			return change{}
		}
		return change{
			ID:       data.ChatKey,
			Activity: true,
			Started:  event.Name == "chat-turn-start" || event.Name == "chat-queued",
			History:  event.Name == "chat-done",
		}
	}
	return change{}
}

// Next начинает с полной сверки, включая события между открытием окна и SSE.
// После разрыва или переполнения слушатель получит ошибку и повторит подписку.
func (f *Feed) Next() []byte {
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
			if c := changed(event); c != (change{}) {
				data, _ := json.Marshal(c)
				return data
			}
		}
	}
	return []byte(`{"end":true}`)
}

func (f *Feed) Stop() {
	f.cancel()
}
