package chats

import (
	"context"
	"encoding/json"
	"sync"
	"time"

	"grigdesk.local/tools/client/core/internal/chat"
	"grigdesk.local/tools/client/core/platform/events"
)

type turnKey struct {
	port   int
	chatID string
	turnID string
}

type liveTurn struct {
	turnKey
	cancel     context.CancelFunc
	generation int
	dead       bool
	runID      string
	startedAt  int64
	window     chat.Window
	output     chat.TurnOutput
}

var activity struct {
	sync.Mutex
	turns map[turnKey]*liveTurn
}

// Подписка существует, пока окно отслеживает ход. Окончательный статус
// подтверждает опрос, события потока нужны только для живой строки и хронологии.
// Первый опрос только открывает подписку: снимок появляется со следующего чтения.
func progress(port int, q Query, finished bool) *chat.Turn {
	activity.Lock()
	defer activity.Unlock()
	key := turnKey{port: port, chatID: q.ChatID, turnID: q.TurnID}
	live := activity.turns[key]
	if finished {
		if live != nil {
			if live.cancel != nil {
				live.cancel()
			}
			delete(activity.turns, key)
		}
		return nil
	}

	if live != nil {
		if live.dead {
			// Обрыв потока не стирает уже показанные шаги. Следующий опрос
			// открывает новую подписку на том же окне и сверяется со снимком.
			live.generation++
			live.dead = false
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
			live.cancel = cancel
			go live.listen(ctx, q, live.generation, cancel)
		}
		return live.snapshotLocked()
	}
	if activity.turns == nil {
		activity.turns = make(map[turnKey]*liveTurn)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	live = &liveTurn{turnKey: key, cancel: cancel, generation: 1}
	activity.turns[key] = live
	go live.listen(ctx, q, live.generation, cancel)
	return nil
}

// listen держит окно шагов одного хода. Подписка открывается до чтения снимка,
// чтобы шаги, пришедшие во время снимка, не потерялись. runId всегда читается
// из живого состояния: первый снимок мог быть получен до старта хода.
func (live *liveTurn) listen(ctx context.Context, q Query, generation int, cancel context.CancelFunc) {
	defer func() {
		cancel()
		activity.Lock()
		if activity.turns[live.turnKey] == live && live.generation == generation {
			live.dead = true
			time.AfterFunc(5*time.Second, func() { live.expire(generation) })
		}
		activity.Unlock()
	}()
	stream, ready := events.Shared.SubscribeReady(ctx, live.port, "chat-")
	select {
	case <-ready:
	case <-ctx.Done():
		return
	case <-time.After(5 * time.Second):
		// Подключение ещё не подтверждено: снимок ниже всё равно даст актуальное
		// состояние, а следующие события придут после готовности потока.
	}
	// Имя не должно затенять cancel подписки: отложенный вызов в defer отменяет
	// именно контекст потока, а не уже отработавший срок чтения снимка.
	bounded, stopSnapshot := context.WithTimeout(ctx, 5*time.Second)
	_, run, _, failure := readRuns(bounded, live.port, live.chatID)
	stopSnapshot()
	if failure == "" && run != nil && run.TurnID == live.turnID {
		started := time.Now().UnixMilli() - max(0, run.ElapsedMs)
		activity.Lock()
		live.runID = run.RunID
		live.output = run.TurnOutput
		if live.startedAt == 0 {
			live.startedAt = started
		}
		for _, step := range run.Steps {
			live.window.Add(step)
		}
		activity.Unlock()
	}
	for event := range stream {
		var payload struct {
			chat.TurnOutput
			ChatKey   string
			TurnID    string
			RunID     string
			At        int64
			ElapsedMs int64
			Steps     []chat.Step
			Step      chat.Step
		}
		if json.Unmarshal(event.Data, &payload) != nil || payload.ChatKey != live.chatID {
			continue
		}
		switch event.Name {
		case "chat-turn-start":
			if payload.TurnID != live.turnID {
				continue
			}
			activity.Lock()
			if payload.RunID != "" && payload.RunID != live.runID {
				live.runID = payload.RunID
				live.output = chat.TurnOutput{}
			}
			if live.startedAt == 0 {
				if payload.ElapsedMs > 0 {
					live.startedAt = time.Now().UnixMilli() - payload.ElapsedMs
				} else {
					live.startedAt = time.Now().UnixMilli()
				}
			}
			for _, step := range payload.Steps {
				live.window.Add(step)
			}
			activity.Unlock()
		case "chat-done":
			if payload.TurnID == live.turnID {
				return
			}
		case "chat-progress":
			// Точный замер заменяет оценку целиком. Счётчик не добавляет
			// в хронологию шаги и не переносится на соседний запуск.
			activity.Lock()
			if live.runID != "" && payload.RunID == live.runID {
				live.output = payload.TurnOutput
			}
			activity.Unlock()
		case "chat-step":
			if live.accepts(payload.RunID) {
				live.update(payload.Step)
			}
		}
	}
}

// accepts сверяет событие с актуальным runId хода под одной блокировкой.
// Пустой идентификатор до chat-turn-start не открывает приём чужих шагов.
func (live *liveTurn) accepts(runID string) bool {
	if runID == "" {
		return false
	}
	activity.Lock()
	defer activity.Unlock()
	return live.runID != "" && live.runID == runID
}

// Если обрыв не перекрыт следующей подпиской, освобождаем окно через паузу.
// Новая подписка увеличивает generation и не даёт старому таймеру удалить её.
func (live *liveTurn) expire(generation int) {
	activity.Lock()
	defer activity.Unlock()
	if activity.turns[live.turnKey] == live && live.generation == generation && live.dead {
		delete(activity.turns, live.turnKey)
	}
}

// В окне хронологии остаются те же публичные шаги, что попадут в историю:
// вызовы, их итоги и пояснения. Вывод команд, служебные данные и внутренние
// шаги не проецируются.
func (live *liveTurn) update(step chat.Step) {
	activity.Lock()
	defer activity.Unlock()
	live.window.Add(step)
}

// snapshotLocked читает окно под уже удерживаемой блокировкой: слушатель
// пишет в него из своей горутины, пока опрос собирает ответ окну.
func (live *liveTurn) snapshotLocked() *chat.Turn {
	turn := live.window.Snapshot(live.runID, live.startedAt)
	turn.TurnOutput = live.output
	return &turn
}
