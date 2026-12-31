//go:build linux && !android

package chats

import (
	"fmt"
	"io"
	"net/http"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"grigdesk.local/tools/client/core/internal/chat"
	"grigdesk.local/tools/client/core/internal/testserver"
)

// writeSSE отправляет одно событие потока и сбрасывает буфер.
func writeSSE(w http.ResponseWriter, name, data string) {
	flusher, _ := w.(http.Flusher)
	fmt.Fprintf(w, "event: %s\ndata: %s\n\n", name, data)
	if flusher != nil {
		flusher.Flush()
	}
}

// sseHeaders открывает поток и подтверждает готовность до ожидания снимка.
func sseHeaders(w http.ResponseWriter) {
	w.Header().Set("Content-Type", "text/event-stream")
	w.WriteHeader(http.StatusOK)
	if flusher, ok := w.(http.Flusher); ok {
		flusher.Flush()
	}
}

// waitTurn опрашивает окно хода, пока условие не выполнится или не истечёт срок.
func waitTurn(t *testing.T, port int, q Query, ready func(*chat.Turn) bool) *chat.Turn {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		if turn := progress(port, q, false); turn != nil && ready(turn) {
			return turn
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("живой ход не получил ожидаемые шаги")
	return nil
}

// Первый снимок активного состояния может прийти до старта хода: runId тогда
// пуст. chat-turn-start обязан обновить тот же живой ход, а следующие шаги —
// приниматься. Чужие шаги и шаги прошлого запуска отбрасываются, а изменение
// содержимого с тем же id и временем доходит до существующей строки.
func TestLiveTurnRunIDAfterSnapshot(t *testing.T) {
	var once sync.Once
	snapshotted := make(chan struct{})
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/chat/active":
			once.Do(func() { close(snapshotted) })
			io.WriteString(w, `{"protocol":1,"active":[],"queued":[]}`)
		case "/api/events":
			sseHeaders(w)
			<-snapshotted
			writeSSE(w, "chat-step",
				`{"chatKey":"chat","runId":"old-run","step":`+
					`{"k":"tool","id":"old","name":"Read","title":"old.qml","at":1}}`)
			writeSSE(w, "chat-turn-start", `{"chatKey":"chat","turnId":"turn","runId":"late-run","at":100}`)
			writeSSE(w, "chat-progress",
				`{"chatKey":"chat","runId":"late-run","tokens":91,"tokensIsEstimate":true}`)
			writeSSE(w, "chat-progress", `{"chatKey":"chat","runId":"late-run","tokens":75}`)
			writeSSE(w, "chat-progress", `{"chatKey":"chat","runId":"old-run","tokens":420}`)
			writeSSE(w, "chat-progress", `{"chatKey":"other","runId":"late-run","tokens":123}`)
			writeSSE(w, "chat-step",
				`{"chatKey":"other","runId":"late-run","step":`+
					`{"k":"tool","id":"foreign","name":"Bash","title":"rm -rf","at":2}}`)
			writeSSE(w, "chat-step",
				`{"chatKey":"chat","runId":"late-run","step":`+
					`{"k":"tool","id":"a","name":"Read","title":"A.qml","at":200}}`)
			writeSSE(w, "chat-step",
				`{"chatKey":"chat","runId":"late-run","step":`+
					`{"k":"tool","id":"a","name":"Read","title":"B.qml","at":200}}`)
			writeSSE(w, "chat-step",
				`{"chatKey":"chat","runId":"late-run","step":`+
					`{"k":"res","id":"a","ok":true,"at":201}}`)
			<-r.Context().Done()
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	})
	q := Query{Kind: "poll", ChatID: "chat", TurnID: "turn"}
	defer progress(port, q, true)
	turn := waitTurn(t, port, q, func(turn *chat.Turn) bool {
		return len(turn.Actions) == 1 && turn.Actions[0].Status == "done"
	})
	if turn.Tokens != 75 || turn.TokensIsEstimate {
		t.Fatalf("точный итог своего запуска: %+v", turn)
	}
	if turn.Actions[0].Title != "Read" || turn.Actions[0].Detail != "B.qml" ||
		turn.Actions[0].Key != "a" || turn.Current != nil {
		t.Fatalf("действия %+v, текущее %+v", turn.Actions, turn.Current)
	}
}

// Ход в очереди видит в снимке предыдущий активный запуск. Его runId не
// присваивается, старые шаги игнорируются, и только собственный
// chat-turn-start открывает окно для следующих шагов.
func TestLiveTurnQueuedStart(t *testing.T) {
	var once sync.Once
	snapshotted := make(chan struct{})
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/chat/active":
			once.Do(func() { close(snapshotted) })
			io.WriteString(w, `{"protocol":1,"active":[{"chatKey":"chat","turnId":"old-turn",
				"runId":"old-run","steps":[{"k":"tool","id":"old","name":"Read","title":"old.qml","at":1}]}],
				"queued":[{"chatKey":"chat","turnId":"turn"}]}`)
		case "/api/events":
			sseHeaders(w)
			<-snapshotted
			writeSSE(w, "chat-step",
				`{"chatKey":"chat","runId":"old-run","step":`+
					`{"k":"tool","id":"old","name":"Read","title":"old.qml","at":2}}`)
			writeSSE(w, "chat-turn-start", `{"chatKey":"chat","turnId":"turn","runId":"new-run","at":100}`)
			writeSSE(w, "chat-step",
				`{"chatKey":"chat","runId":"new-run","step":`+
					`{"k":"tool","id":"new","name":"Bash","title":"go test","at":200}}`)
			writeSSE(w, "chat-step",
				`{"chatKey":"chat","runId":"new-run","step":`+
					`{"k":"res","id":"new","ok":true,"at":201}}`)
			<-r.Context().Done()
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	})
	q := Query{Kind: "poll", ChatID: "chat", TurnID: "turn"}
	defer progress(port, q, true)
	turn := waitTurn(t, port, q, func(turn *chat.Turn) bool {
		return len(turn.Actions) == 1 && turn.Actions[0].Status == "done"
	})
	if turn.Actions[0].Detail != "go test" || turn.Actions[0].Key != "new" ||
		turn.Actions[0].Title != "Bash" {
		t.Fatalf("действия %+v", turn.Actions)
	}
}

// Открытие чата посреди хода наполняет окно из снимка активного запуска.
// Повтор события отбрасывается, а тот же id и время с изменённым патчем
// всё ещё обновляют строку.
func TestLiveTurnMidWorkAndReconnect(t *testing.T) {
	var streams atomic.Int32
	var updated atomic.Bool
	var once sync.Once
	snapshotted := make(chan struct{})
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/chat/active":
			once.Do(func() { close(snapshotted) })
			diff := `@@ -1 +1 @@\n-a\n+b`
			if updated.Load() {
				diff = `@@ -1 +1 @@\n-old\n+new\n+more`
			}
			fmt.Fprintf(w, `{"protocol":1,"active":[{"chatKey":"chat","turnId":"turn","runId":"mid-run",
				"elapsedMs":1200,"tokens":42,"tokensIsEstimate":true,"steps":[
					{"k":"tool","id":"m","name":"Edit","title":"Mid.qml","at":10,
					 "changes":[{"path":"/repo/Mid.qml","kind":"update","diff":"%s"}]},
					{"k":"res","id":"m","ok":true,"at":11}
				]}]}`, diff)
		case "/api/events":
			index := streams.Add(1)
			sseHeaders(w)
			if index == 1 {
				<-snapshotted
				writeSSE(w, "chat-step",
					`{"chatKey":"chat","runId":"mid-run","step":`+
						`{"k":"tool","id":"m","name":"Edit","title":"Mid.qml","at":10,`+
						`"changes":[{"path":"/repo/Mid.qml","kind":"update",`+
						`"diff":"@@ -1 +1 @@\n-a\n+b"}]}}`)
				writeSSE(w, "chat-step",
					`{"chatKey":"chat","runId":"mid-run","step":`+
						`{"k":"res","id":"m","ok":true,"at":11}}`)
				// A late patch with the same id and timestamp is a real update.
				updated.Store(true)
				writeSSE(w, "chat-step",
					`{"chatKey":"chat","runId":"mid-run","step":`+
						`{"k":"tool","id":"m","name":"Edit","title":"Mid.qml","at":10,`+
						`"changes":[{"path":"/repo/Mid.qml","kind":"update",`+
						`"diff":"@@ -1 +1 @@\n-old\n+new\n+more"}]}}`)
				return
			}
			<-r.Context().Done()
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	})
	q := Query{Kind: "poll", ChatID: "chat", TurnID: "turn"}
	defer progress(port, q, true)
	turn := waitTurn(t, port, q, func(turn *chat.Turn) bool {
		return len(turn.Actions) == 1 && turn.Actions[0].Added == 2
	})
	if turn.Tokens != 42 || !turn.TokensIsEstimate {
		t.Fatalf("оценка из снимка: %+v", turn)
	}
	if turn.Actions[0].Status != "done" || turn.StartedAt == 0 ||
		turn.Actions[0].Changes[0].Removed != 1 {
		t.Fatalf("снимок %+v", turn)
	}
	// Поток закрывается после позднего патча. Следующие опросы подписываются
	// заново и читают свежий снимок без потери и дублирования действия.
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		if streams.Load() >= 2 {
			break
		}
		progress(port, q, false)
		time.Sleep(10 * time.Millisecond)
	}
	if streams.Load() < 2 {
		t.Fatal("подписка не восстановилась после обрыва потока")
	}
	if turn = waitTurn(t, port, q, func(turn *chat.Turn) bool {
		return len(turn.Actions) == 1 && turn.Actions[0].Added == 2
	}); turn.Actions[0].Status != "done" {
		t.Fatal(turn.Actions)
	}
}

// Длинный поток более 400 шагов сохраняет свежее окно и счётчик вытеснения,
// совпадая со скользящим окном сервера.
func TestLiveTurnLongStream(t *testing.T) {
	var once sync.Once
	snapshotted := make(chan struct{})
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/chat/active":
			once.Do(func() { close(snapshotted) })
			io.WriteString(w, `{"protocol":1,"active":[],"queued":[]}`)
		case "/api/events":
			sseHeaders(w)
			<-snapshotted
			writeSSE(w, "chat-turn-start", `{"chatKey":"chat","turnId":"turn","runId":"long","at":100}`)
			for i := 0; i < 420; i++ {
				writeSSE(w, "chat-step", fmt.Sprintf(
					`{"chatKey":"chat","runId":"long","step":`+
						`{"k":"tool","id":"s%d","name":"Read","title":"f%d.qml","at":%d}}`,
					i, i, 100+i))
			}
			<-r.Context().Done()
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	})
	q := Query{Kind: "poll", ChatID: "chat", TurnID: "turn"}
	defer progress(port, q, true)
	turn := waitTurn(t, port, q, func(turn *chat.Turn) bool {
		return turn.Steps == 420
	})
	if turn.Actions[0].Dropped != 20 || len(turn.Actions) != 401 ||
		turn.Actions[1].Detail != "f20.qml" || turn.Current == nil ||
		turn.Current.Detail != "f419.qml" {
		t.Fatalf("окно %d, первое %+v, текущее %+v", len(turn.Actions), turn.Actions[0], turn.Current)
	}
}

// После chat-done подписка снимается сразу, а не по пятиминутному сроку:
// отложенная отмена в listen относится к контексту потока, а не к чтению снимка.
func TestLiveTurnDoneReleasesStream(t *testing.T) {
	closed := make(chan struct{})
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/chat/active":
			fmt.Fprint(w, `{"protocol":1,"active":[{"chatKey":"chat","turnId":"turn",`+
				`"runId":"run","elapsedMs":5,"steps":[]}]}`)
		case "/api/events":
			sseHeaders(w)
			writeSSE(w, "chat-done", `{"chatKey":"chat","turnId":"turn","runId":"run"}`)
			<-r.Context().Done()
			close(closed)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	})
	q := Query{Kind: "poll", ChatID: "chat", TurnID: "turn"}
	progress(port, q, false)
	defer progress(port, q, true)
	select {
	case <-closed:
	case <-time.After(5 * time.Second):
		t.Fatal("подписка не освободила соединение после chat-done")
	}
}
