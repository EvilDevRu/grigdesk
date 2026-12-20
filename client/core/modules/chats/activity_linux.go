//go:build linux && !android

package chats

import (
	"context"
	"encoding/json"
	"sync"
	"time"

	"grigdesk.local/tools/client/core/internal/chat"
	"grigdesk.local/tools/client/core/platform/events"
)

type liveTurn struct {
	port   int
	chatID string
	turnID string
	cancel context.CancelFunc
	text   string
	retry  time.Time
}

var activity struct {
	sync.Mutex
	current *liveTurn
}

// Подписка существует, пока окно отслеживает ход. Окончательный статус
// подтверждает опрос, краткие уведомления нужны только для строки прогресса.
func progress(port int, q Query, finished bool) string {
	activity.Lock()
	defer activity.Unlock()
	live := activity.current
	same := live != nil && live.port == port && live.turnID == q.TurnID && live.chatID == q.ChatID
	if finished {
		if same {
			live.cancel()
			activity.current = nil
		}
		return ""
	}

	if same && (live.retry.IsZero() || time.Now().Before(live.retry)) {
		return live.text
	}
	if live != nil {
		live.cancel()
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	live = &liveTurn{port: port, chatID: q.ChatID, turnID: q.TurnID, cancel: cancel}
	activity.current = live
	go live.listen(ctx, q)
	return ""
}

// Сервер пишет события в raw-ответ без заголовков обычного JSON API.
// Проверяем тип потока и привязываемся к runId через подтверждённую пару chatKey/turnId.
func (live *liveTurn) listen(ctx context.Context, q Query) {
	defer func() {
		live.cancel()
		activity.Lock()
		live.retry = time.Now().Add(5 * time.Second)
		activity.Unlock()
	}()
	stream := events.Shared.Subscribe(ctx, live.port, "chat-")
	bounded, cancel := context.WithTimeout(ctx, 5*time.Second)
	runID := activeRun(bounded, live.port, q)
	cancel()
	for event := range stream {
		var payload struct {
			ChatKey string
			TurnID  string
			RunID   string
			Step    chat.Step
		}
		if json.Unmarshal(event.Data, &payload) != nil || payload.ChatKey != live.chatID {
			continue
		}
		switch event.Name {
		case "chat-turn-start":
			if payload.TurnID == live.turnID {
				runID = payload.RunID
			}
		case "chat-done":
			if payload.TurnID == live.turnID {
				return
			}
		case "chat-step":
			if runID != "" && payload.RunID == runID {
				live.update(payload.Step)
			}
		}
	}
}

// В короткой строке над редактором виден только публичный текст или имя инструмента.
// Содержимое команд, служебные данные и внутренние шаги не проецируются.
func (live *liveTurn) update(step chat.Step) {
	if text, ok := step.Activity(); ok {
		activity.Lock()
		live.text = text
		activity.Unlock()
	}
}
