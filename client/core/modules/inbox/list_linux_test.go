//go:build linux && !android

package inbox

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"grigdesk.local/tools/client/core/internal/testserver"
)

// Две карточки с одинаковым mixed попадают в разные вкладки. Для списка
// не передаём переписку, адреса, версии решений и названия вложений.
func TestList(t *testing.T) {
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		if path != "/api/inbox" {
			t.Error(path)
			return
		}
		fmt.Fprintf(w, `{
			"taskBoards":[{"id":"other","name":"Другая","generation":0,"projects":true,"secret":"private"}],
			"channels":[
				{"id":"telegram","connection":"connected","plugin":"enabled","activationVersion":0},
				{"id":"github","connection":"connected","plugin":"enabled","activationVersion":1,"readOnly":true}
			],
			"errors":[{"channel":"other","description":"private"}],
			"worker":{"judging":{"ref":"open","channel":"private"},"lastError":"private"},
			"truncated":true,
			"items":[
				{"ref":"done","status":"mixed","revision":"%[1]s","channel":{"id":"github","label":"GitHub"},
				 "source":{"title":"repo #1","url":"private"},"messages":[
					{"messageRef":"a","text":"old","decision":{"status":"task","taskId":"10"}},
					{"messageRef":"b","decision":{"status":"skipped","decisionId":"private","version":1}}]},
				{"ref":"open","status":"mixed","revision":"%[1]s","channel":{"id":"telegram","label":"Telegram"},
				 "source":{"title":"Каталог"},"title":"Цена","project":"store","messages":[
					{"messageRef":"c","occurredAt":44,"decision":{"status":"task","taskId":"11"}},
					{"messageRef":"d","occurredAt":42,"text":"private","author":{"name":"private"},
					 "attachments":[{"name":"private"}]}]}
			]
		}`, revision)
	})
	list := func(q Query) Reply {
		t.Helper()
		q.Kind = "list"
		return Handle(t.Context(), port, q)
	}

	r := list(Query{})
	if len(r.TaskBoards) != 1 || r.TaskBoards[0].ID != "other" || !r.TaskBoards[0].Projects {
		t.Fatal(r.TaskBoards)
	}
	raw, _ := json.Marshal(r)
	if r.Error != "" || !r.Truncated || !r.Partial || r.Judging != "open" || len(r.Rows) != 2 || r.Item != nil ||
		strings.Contains(string(raw), "private") || strings.Contains(string(raw), "messages") {
		t.Fatal(string(raw))
	}

	first, second := r.Rows[0], r.Rows[1]
	if first.Title != "repo #1" || first.Remaining != 0 || first.Total != 2 ||
		second.Remaining != 1 || second.Total != 2 || !second.Files || second.LastAt != 44 ||
		second.Source != "Каталог" || second.Channel != "telegram" || second.Project != "store" {
		t.Fatal(r.Rows)
	}

	for _, q := range []Query{{Preview: true}, {Ref: "open"}} {
		r = list(q)
		if r.Item == nil || r.Item.Ref != "open" || r.ReadOnly || len(r.Rows) != 2 {
			t.Fatal(r)
		}
	}
	r = list(Query{Preview: true, History: true})
	if r.Item == nil || r.Item.Ref != "done" || !r.ReadOnly {
		t.Fatal(r)
	}
	r = list(Query{Preview: true, Ref: "missing"})
	if r.Item != nil || len(r.Rows) != 2 {
		t.Fatal(r)
	}
	for _, q := range []Query{{Ref: "../invalid"}, {ChatID: 8}, {ThreadID: 4}} {
		if r = list(q); r.Error != "invalid" || len(r.Rows) != 0 {
			t.Fatal(r)
		}
	}
}

// Пример содержит историю, частичные решения и два источника. Прямой
// выбор любой строки в деморежиме не открывает запись даже при наличии решения.
func TestDemoList(t *testing.T) {
	page := Handle(t.Context(), 0, Query{Kind: "list"})
	channels := map[string]bool{}
	var pending, completed, partial bool
	for _, row := range page.Rows {
		result := Handle(t.Context(), 0, Query{Kind: "detail", Ref: row.Ref})
		if result.Error != "" || result.Item == nil || result.Item.Ref != row.Ref || !result.ReadOnly {
			t.Fatalf("Не открылась строка %s", row.Ref)
		}
		channels[row.Channel] = true
		if row.Channel == "github" && row.Total != 1 {
			t.Fatal("Одно обращение GitHub должно содержать один issue")
		}
		pending = pending || row.Remaining == row.Total
		completed = completed || row.Remaining == 0
		partial = partial || row.Remaining > 0 && row.Remaining < row.Total
	}
	if !pending || !completed || !partial || !channels["telegram"] || !channels["github"] {
		t.Fatal(page)
	}
}

// Демо-карточка открывается в своём чате и теме только для чтения.
// Чужая тема или чат не дают открыть карточку из общей ленты.
func TestDemoTopic(t *testing.T) {
	for _, q := range []Query{
		{
			Ref:      "demo_payment",
			ChatID:   -1001951034501,
			ThreadID: 162,
		},
		{
			Ref:    "demo_push",
			ChatID: -1001951034503,
		},
		{
			Ref:    "demo_csv",
			ChatID: -1001951034504,
		},
	} {
		q.Kind = "detail"
		r := Handle(t.Context(), 0, q)
		if r.Error != "" || r.Item == nil || r.Item.Ref != q.Ref || !r.ReadOnly || len(r.Rows) != 1 {
			t.Fatalf("%+v: ожидалась карточка для чтения и одна строка, ответ %+v", q, r)
		}
	}

	for _, q := range []Query{
		{
			Ref:      "demo_payment",
			ChatID:   -1001951034501,
			ThreadID: 124,
		},
		{
			Ref:    "demo_mayak",
			ChatID: -1001951034504,
		},
	} {
		q.Kind = "detail"
		r := Handle(t.Context(), 0, q)
		if r.Error != "inboxChanged" || r.Item != nil {
			t.Fatalf("%+v: нужен inboxChanged без карточки, код %q, карточка: %t",
				q, r.Error, r.Item != nil)
		}
	}

	q := Query{
		Kind:     "detail",
		Ref:      "demo_mayak",
		ChatID:   -1001951034501,
		ThreadID: 124,
	}
	for _, thread := range []int64{124, 0} {
		q.ThreadID = thread
		r := Handle(t.Context(), 0, q)
		if r.Error != "" || r.Item == nil || r.Item.Ref != q.Ref || !r.ReadOnly {
			t.Fatal(r)
		}
	}

	q.ThreadID = 210
	if r := Handle(t.Context(), 0, q); r.Error != "inboxChanged" || r.Item != nil {
		t.Fatal(r)
	}
	q.ChatID = -1001951034503
	q.ThreadID = 0
	if r := Handle(t.Context(), 0, q); r.Error != "inboxChanged" || r.Item != nil {
		t.Fatal(r)
	}
}
