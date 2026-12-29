//go:build linux && !android

package chats

import (
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"grigdesk.local/tools/client/core/internal/testserver"
)

// В общем снимке встречаются разные типы запросов. Поля соседней сессии,
// неподписанное решение и служебные данные не должны попасть в окно.
func TestWaitingRequests(t *testing.T) {
	version := strings.Repeat("a", 64)
	data := strings.ReplaceAll(`{"waiting":[
		{"pid":"p1","chatKey":"a","chatTitle":"A","tool":"Bash","version":"VERSION",
		"input":{"command":"go test","cwd":"/work","description":"tests","timeout":50},"secret":"private"},
		{"pid":"p2","version":"VERSION","questions":[{"question":"Q","options":[{"label":"A"}]}]},
		{"pid":"p3","version":"VERSION","prompt":"Proceed?","structured":true,
		 "questions":[],"actions":["accept","cancel"]},
		{"pid":"p4","version":"VERSION","tool":"P","input":{"plan":"T","extra":123,
		 "choices":[{"id":"one","label":"A","kind":"allow_once"}]}},
		{"pid":"p5","version":"VERSION","tool":"SQL","origin":"db"},
		{"pid":"p6","tool":"No version"},
		{"pid":"../p7","tool":"bad","version":"VERSION"},
		{"pid":"p8","origin":"ssh","chatKey":"a","chatTitle":"A","command":"pwd && id",
		 "user":"root","server":{"host":"::1","port":2222},"tab":{"projectId":"dev","label":"web · 2"},
		 "actions":["accept"],"questions":[],"secret":"private"},
		{"pid":"p9","origin":"ssh","command":"pwd","user":"root","tab":{"label":"web"}}
	]}`, "VERSION", version)
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" || r.URL.String() != "/api/chat/waiting?include=ssh" {
			t.Error(r.URL)
		}
		io.WriteString(w, data)
	})

	page := Handle(t.Context(), port, Query{Kind: "waiting"})
	rows, ok := page.Rows.([]waitingRequest)

	if !ok || page.Error != "" || len(rows) != 5 {
		t.Fatalf("Снимок очереди: %+v", page)
	}
	if rows[0].Kind != "permission" || rows[0].Details != "go test" ||
		rows[0].Directory != "/work" || rows[0].Reason != "tests" ||
		rows[0].Version != version || rows[0].ChatTitle != "A" || rows[1].Kind != "question" ||
		rows[1].Questions[0].Options[0].Label != "A" || rows[2].Kind != "confirmation" ||
		rows[2].Details != "Proceed?" || rows[3].Kind != "choice" ||
		rows[3].Choices[0].ID != "one" || !strings.Contains(rows[3].Details, "123") {
		t.Fatal(rows)
	}

	ssh := rows[4]
	if ssh.Kind != "ssh" || ssh.PID != "p8" || ssh.Version != ssh.PID || ssh.ChatKey != "a" ||
		ssh.Tab != "dev / web · 2" || ssh.Destination != "root@[::1]:2222" || ssh.Details != "pwd && id" ||
		ssh.Actions != nil || ssh.Questions != nil {
		t.Fatal(ssh)
	}

	encoded, err := json.Marshal(rows)

	if err != nil || strings.Contains(string(encoded), "private") {
		t.Fatal(string(encoded))
	}
}

// Проверяем фильтр общего потока после начальной сверки. Новый запрос
// приходит по ssh-permission без обычного события разрешения чата.
func TestSSHRequestFeed(t *testing.T) {
	ready := make(chan struct{})
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/events" {
			t.Error(r.URL)
			return
		}

		sseHeaders(w)
		select {
		case <-ready:
			writeSSE(w, "ssh-permission", `{"pid":"p8"}`)
		case <-r.Context().Done():
			return
		}
		<-r.Context().Done()
	})
	feed := Subscribe(port)
	defer feed.Stop()
	timer := time.AfterFunc(5*time.Second, feed.Stop)
	defer timer.Stop()

	if packet := string(feed.Next()); packet != `{"sync":true}` {
		t.Fatal(packet)
	}
	close(ready)
	if packet := string(feed.Next()); packet != `{"requests":true}` {
		t.Fatal(packet)
	}
}

// Даже отрицательный ответ должен пройти через очередь SSH. Не отправляем
// решение для другой карточки или запрос с полями обычного разрешения.
func TestSSHRequestReply(t *testing.T) {
	posted := make(chan object, 5)
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || r.URL.String() != "/api/ssh/approvals/p8" {
			t.Error(r.URL)
		}

		var body object
		if json.NewDecoder(r.Body).Decode(&body) != nil {
			t.Error("Ошибка чтения решения")
		}
		posted <- body
		io.WriteString(w, `{"ok":true}`)
	})

	send := func(reply RequestReply) string {
		return Handle(t.Context(), port, Query{Kind: "reply", RequestID: "p8", Reply: &reply}).Error
	}

	allow := true
	for _, invalid := range []RequestReply{
		{Origin: "ssh", ExpectedVersion: "p9", Allow: &allow},
		{Origin: "ssh", ExpectedVersion: "p8"},
		{Origin: "ssh", ExpectedVersion: "p8", Allow: &allow, Choice: "remember"},
		{Origin: "db", ExpectedVersion: strings.Repeat("b", 64), Allow: &allow},
	} {
		if send(invalid) != "invalid" {
			t.Fatal(invalid)
		}
	}

	for _, decision := range []bool{false, true} {
		if err := send(RequestReply{Origin: "ssh", ExpectedVersion: "p8", Allow: &decision}); err != "" {
			t.Fatal(err)
		}

		body := <-posted
		if len(body) != 1 || body["allow"] != decision {
			t.Fatal(body)
		}
	}
}

// Проверяем настоящий POST для обоих решений, включая явный false. Отказ
// при смене версии не должен приводить к повтору или разрешению на сессию.
func TestRequestReply(t *testing.T) {
	version := strings.Repeat("b", 64)
	posted := make(chan object, 5)
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || r.URL.Path != "/api/chat/permission/p1" {
			t.Error(r.URL)
		}

		var body object

		if json.NewDecoder(r.Body).Decode(&body) != nil || body["expectedVersion"] != version {
			t.Error(body)
		}

		posted <- body

		if body["allow"] == false {
			w.WriteHeader(http.StatusConflict)
			io.WriteString(w, `{"error":"state_changed"}`)

			return
		}

		io.WriteString(w, `{"ok":true}`)
	})

	send := func(pid string, reply RequestReply) string {
		return Handle(t.Context(), port, Query{
			Kind:      "reply",
			RequestID: pid,
			Reply:     &reply,
		}).Error
	}

	for _, allow := range []bool{true, false} {
		reply := RequestReply{
			ExpectedVersion: version,
			Allow:           &allow,
		}

		if send("../p1", reply) != "invalid" || send("p1", RequestReply{Allow: &allow}) != "invalid" {
			t.Fatal("Принято решение без версии или с недопустимым адресом")
		}
		err := send("p1", reply)

		if allow && err != "" || !allow && err != "expired" {
			t.Fatal(err)
		}
		body := <-posted

		if len(body) != 2 || body["allow"] != allow {
			t.Fatal(body)
		}
	}

	reply := RequestReply{
		ExpectedVersion: version,
		Action:          "accept",
		Answers:         []requestAnswer{{Key: "test", Value: false}},
	}

	if err := send("p1", reply); err != "" {
		t.Fatal(err)
	}

	body := <-posted

	if len(body) != 3 || body["action"] != "accept" || body["answers"].([]any)[0].(object)["value"] != false {
		t.Fatal(body)
	}
	if len(posted) != 0 {
		t.Fatal("Лишняя отправка")
	}
}
