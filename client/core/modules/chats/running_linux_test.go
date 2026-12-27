//go:build linux && !android

package chats

import (
	"encoding/json"
	"io"
	"net/http"
	"testing"

	"grigdesk.local/tools/client/core/internal/chat"
	"grigdesk.local/tools/client/core/internal/testserver"
)

// Фильтр работающих чатов идёт отдельным запросом к тому же маршруту: без поиска
// и проекта, со страницей 40 строк и явной областью архива. Признак filtersProtocol
// переходит в окно только при подтверждении сервером, иначе включается резервный
// источник — локальные ходы.
func TestWorkingList(t *testing.T) {
	var protocol = "1"

	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		p := r.URL.Query()
		if r.Method != "GET" || r.URL.Path != "/api/chat/store/list" || p.Get("working") != "1" ||
			p.Get("page") != "1" || p.Get("limit") != "40" || p.Has("q") || p.Has("project") ||
			(p.Get("archived") != "0" && p.Get("archived") != "1") {
			t.Error("Неверная выборка работающих чатов: " + r.URL.String())
			w.WriteHeader(http.StatusBadRequest)
			return
		}

		head := `{"listProtocol":2,"historyWindowProtocol":1,"filtersProtocol":` + protocol + `,`
		switch {
		case p.Get("archived") == "1":
			io.WriteString(w, head+`"sessions":[],"archived":[{"id":"z","title":"Z"}],
				"page":{"hasMore":false},"summary":{"active":9,"archived":1,"unread":0}}`)
		case p.Get("cursor") == "c2":
			io.WriteString(w, head+`"sessions":[{"id":"c","title":"C"}],"archived":[],
				"page":{"hasMore":false},"summary":{"active":9,"archived":1,"unread":0}}`)
		default:
			io.WriteString(w, head+`"sessions":[{"id":"a","title":"A"},{"id":"b","title":"B"}],"archived":[],
				"page":{"hasMore":true,"nextCursor":"c2"},"summary":{"active":9,"archived":1,"unread":0}}`)
		}
	})

	ctx := t.Context()
	active := Handle(ctx, port, Query{Kind: "list", Filter: "working"})
	if active.Error != "" || !active.FiltersProtocol || active.Cursor != "c2" ||
		len(active.Rows.([]chat.Head)) != 2 || active.Summary.Active != 9 {
		t.Fatalf("активные: %+v", active)
	}
	second := Handle(ctx, port, Query{Kind: "list", Filter: "working", Cursor: "c2"})
	if second.Error != "" || !second.FiltersProtocol || second.Cursor != "" ||
		len(second.Rows.([]chat.Head)) != 1 || second.Rows.([]chat.Head)[0].ID != "c" {
		t.Fatalf("вторая страница: %+v", second)
	}
	archived := Handle(ctx, port, Query{Kind: "list", Filter: "working", Archived: true})
	if archived.Error != "" || len(archived.Rows.([]chat.Head)) != 1 ||
		archived.Rows.([]chat.Head)[0].ID != "z" {
		t.Fatalf("архивные: %+v", archived)
	}

	// Старый сервер игнорирует working=1: признак не подтверждён, и окно не
	// покажет всю выдачу как работающие чаты.
	protocol = "0"
	legacy := Handle(ctx, port, Query{Kind: "list", Filter: "working"})
	if legacy.Error != "" || legacy.FiltersProtocol {
		t.Fatalf("старый сервер: %+v", legacy)
	}
	encoded, _ := json.Marshal(Page{})
	if string(encoded) != `{"compactWindow":0,"turnReady":false,"inTurnReady":false,"rows":null,"cursor":""}` {
		t.Fatalf("лишние поля в странице: %s", encoded)
	}
	demo := Handle(ctx, 0, Query{Kind: "list", Filter: "working"})
	if demo.Error != "" || demo.FiltersProtocol || len(demo.Rows.([]chat.Head)) != 0 {
		t.Fatalf("демо: %+v", demo)
	}
}
