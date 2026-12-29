//go:build linux && !android

package inbox

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"

	"grigdesk.local/tools/client/core/internal/testserver"
)

var revision = "v1_" + strings.Repeat("x", 43)

// Выбор доски доходит до HTTP вместе с нулевым поколением. Подпись
// остаётся в окне, а исход ответа бота не скрывает пропуск файлов.
func TestTaskBoard(t *testing.T) {
	var calls atomic.Int32
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		var body map[string]any
		if json.NewDecoder(r.Body).Decode(&body) != nil || len(body) != 6 ||
			body["board"] != "other" || body["generation"] != float64(0) ||
			body["groupId"] != float64(7) || body["operatorNote"] != "note" {
			t.Error(body)
		}
		io.WriteString(w, `{"decision":{"decisionId":"d1","version":1},"taskId":"17","filesOmitted":true}`)
	})
	q := Query{
		Kind:        "task",
		Ref:         "opaque",
		Revision:    revision,
		MessageRefs: []string{"m1"},
		Board:       "other",
		Generation:  new(int64),
		GroupID:     7,
		Note:        "note",
	}
	if result := Handle(t.Context(), port, q); result.TaskID != "17" || !result.FilesOmitted {
		t.Fatal(result)
	}
	q.Generation = nil
	if result := Handle(t.Context(), port, q); result.Error != "invalid" || calls.Load() != 1 {
		t.Fatal(result)
	}
}

// Явный отказ до вызова драйвера позволяет исправить настройки. При
// неизвестном исходе внешней записи сохраняется блокировка повтора.
func TestTaskErrors(t *testing.T) {
	for _, sample := range []struct {
		status int
		code   string
		want   string
	}{
		{503, "no_b24", "inboxNoTracker"},
		{409, "tracker_context_changed", "inboxBoardChanged"},
		{400, "tracker_bad_request", "inboxTaskFields"},
		{503, "indeterminate_task_commit", "inboxUncertain"},
		{502, "b24_failed", "inboxUncertain"},
	} {
		t.Run(sample.code, func(t *testing.T) {
			port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(sample.status)
				fmt.Fprintf(w, `{"error":"%s"}`, sample.code)
			})
			result := Handle(t.Context(), port, Query{
				Kind:        "task",
				Ref:         "opaque",
				Revision:    revision,
				MessageRefs: []string{"m1"},
			})
			if result.Error != sample.want {
				t.Fatal(result)
			}
		})
	}
}

// Сохранённое решение не откатывается, если канал не смог отправить
// уведомление. Клиент должен показать и номер, и отдельное предупреждение.
func TestNotification(t *testing.T) {
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, `{
			"taskId":"17",
			"decision":{"decisionId":"d1","version":1},
			"notification":{"enabled":true,"sent":false,"reason":"unreachable"}
		}`)
	})
	q := Query{
		Kind:        "task",
		Ref:         "opaque_ref",
		Revision:    revision,
		MessageRefs: []string{"m1"},
	}
	reply := Handle(t.Context(), port, q)

	if reply.Error != "" || reply.TaskID != "17" || reply.Notice != "inboxNotifyFailed" {
		t.Fatal(reply)
	}
}

// Не читаем общую очередь для перехода по конкретной теме. Имена двух
// источников совпадают, а открыться должна только карточка с нужной ссылкой.
func TestDetail(t *testing.T) {
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		data, _ := io.ReadAll(r.Body)
		if r.Method != "POST" || r.URL.Path != "/api/inbox/channels/telegram/source" ||
			string(data) != `{"sourceId":"-1001951034501","threadId":"120"}` {
			t.Error(r.Method, r.URL, string(data))
		}
		fmt.Fprintf(w, `{
            "channels":[{"id":"telegram","connection":"connected","plugin":"enabled","activationVersion":0}],
            "items":[
                {"ref":"other","revision":"%s","source":{"title":"Same"},"channel":{"id":"telegram"},
                 "messages":[{"messageRef":"o","text":"hidden"}]},
                {"ref":"target","revision":"%s","source":{"title":"Same"},"channel":{"id":"telegram"},
                 "messages":[{"messageRef":"t","author":{"name":"A","id":"hidden"},"text":"selected",
                              "attachments":[{"name":"a.png","ref":"hidden","size":111}]}]}
            ]
        }`, revision, revision)
	})
	q := Query{
		Kind:     "detail",
		ChatID:   -1001951034501,
		ThreadID: 120,
		Ref:      "target",
	}
	res := Handle(t.Context(), port, q)
	dump, _ := json.Marshal(res)

	if res.Error != "" || res.Item == nil || res.Item.Ref != "target" || res.ReadOnly ||
		res.Item.Messages[0].Text != "selected" || bytes.Contains(dump, []byte("hidden")) {
		t.Fatal(string(dump))
	}

	q.Ref = "gone"
	if result := Handle(t.Context(), port, q); result.Item != nil || result.Error != "inboxChanged" {
		t.Fatal(result)
	}
}

// Отсутствие фильтра на старом сервере, ошибка канала и ответ с посторонними
// сообщениями одинаково исключают подстановку чужого текста в обсуждение.
func TestSourceIsolation(t *testing.T) {
	for _, scenario := range []string{"old", "other", "failed"} {
		t.Run(scenario, func(t *testing.T) {
			port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
				data, _ := io.ReadAll(r.Body)
				if r.Method != "POST" || string(data) != `{"sourceId":"-42","threadId":null}` {
					t.Error(r.Method, string(data))
				}
				if scenario == "old" {
					w.WriteHeader(http.StatusNotFound)
					return
				}

				channel := "github"
				errors := "[]"
				if scenario == "failed" {
					channel = "telegram"
					errors = `[{"channel":"telegram","code":"invalid"}]`
				}

				fmt.Fprintf(w, `{
                    "channels":[{"id":"telegram","plugin":"enabled","activationVersion":0}],
                    "errors":%s,
                    "items":[{"ref":"target","revision":"%s","channel":{"id":"%s"},
                              "messages":[{"messageRef":"1","text":"hidden"}]}]
                }`, errors, revision, channel)
			})
			q := Query{Kind: "detail", ChatID: -42, Ref: "target"}

			if res := Handle(t.Context(), port, q); res.Error == "" || res.Item != nil {
				t.Fatal(res)
			}
		})
	}
}

// На сервер уходит версия выбранного решения и точное подмножество
// сообщений. Ошибку подтверждения задачи нельзя превращать в повтор POST.
func TestDecisions(t *testing.T) {
	for _, kind := range []string{"task", "dismiss", "reset"} {
		t.Run(kind, func(t *testing.T) {
			var calls atomic.Int32
			port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				var body map[string]any
				if r.Method != "POST" || r.URL.Path != "/api/inbox/items/opaque_ref/"+kind ||
					json.NewDecoder(r.Body).Decode(&body) != nil || body["revision"] != revision {
					t.Error("Неверный запрос", r.URL.Path)
					return
				}

				refs := body["messageRefs"].([]any)
				if len(refs) != 1 || refs[0] != "m2" {
					t.Error(body)
				}
				switch kind {
				case "task":
					if len(body) != 3 || body["operatorNote"] != "note" {
						t.Error(body)
					}
					w.WriteHeader(http.StatusBadGateway)
				case "dismiss":
					if len(body) != 2 {
						t.Error(body)
					}
					io.WriteString(w, `{"decision":{"decisionId":"d1","version":1}}`)
				case "reset":
					if len(body) != 4 || body["decisionVersion"] != float64(3) || body["decisionId"] != "d1" {
						t.Error(body)
					}
					io.WriteString(w, `{"decision":null}`)
				}
			})
			q := Query{
				Kind:            kind,
				Ref:             "opaque_ref",
				Revision:        revision,
				MessageRefs:     []string{"m2"},
				Note:            "note",
				DecisionID:      "d1",
				DecisionVersion: 3,
			}
			result := Handle(t.Context(), port, q)
			want := ""
			if kind == "task" {
				want = "inboxUncertain"
			}

			if result.Error != want || calls.Load() != 1 {
				t.Fatal(result, calls.Load())
			}

			q.MessageRefs = []string{"m2", "m2"}
			if Handle(t.Context(), port, q).Error != "invalid" {
				t.Fatal("Приняты дубли сообщений")
			}
			q.Ref = "../other"
			if Handle(t.Context(), port, q).Error != "invalid" || calls.Load() != 1 {
				t.Fatal("Принят неверный адрес")
			}
		})
	}
}
