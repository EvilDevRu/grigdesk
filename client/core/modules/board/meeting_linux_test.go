//go:build linux && !android

package board

import (
	"encoding/json"
	"fmt"
	"net/http"
	"reflect"
	"sync/atomic"
	"testing"
)

// Окно встречи не загружает доску целиком. Права и справочники привязаны
// к подключению, которому затем адресуется ровно одна операция создания.
func TestMeetingCreate(t *testing.T) {
	const prefix = "/api/tracker/atlas/"
	const frame = "deadbeefdeadbeef/p1-00456s.jpg"
	const clip = "deadbeefdeadbeef/p1-00441-030s.mp4"
	var writes atomic.Int32
	port := serve(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case prefix + "context":
			fmt.Fprintf(w, `{"generation":0,"source":"atlas@%s","capabilities":{
				"create":true,"users":true,"projects":true,"attachments":true}}`, scope)
		case prefix + "users":
			fmt.Fprint(w, `{"users":[{"id":"7","name":"Анна"},{"id":"0","name":"Больше нет"}]}`)
		case prefix + "groups":
			fmt.Fprint(w, `{"groups":[{"id":2,"name":"Проект"}]}`)
		case prefix + "tasks":
			writes.Add(1)
			var body map[string]any
			expected := map[string]any{
				"board":         "atlas",
				"title":         "Цена",
				"description":   "Согласована",
				"priority":      float64(2),
				"groupId":       "2",
				"responsibleId": "7",
				"frames":        []any{frame},
				"clips":         []any{clip},
			}
			if json.NewDecoder(r.Body).Decode(&body) != nil || !reflect.DeepEqual(body, expected) {
				t.Errorf("Получено %+v, ожидалось %+v", body, expected)
			}
			fmt.Fprint(w, `{"ok":true,"id":37}`)
		default:
			t.Error("Лишний запрос", r.URL)
		}
	})
	input := Query{
		Kind:       "createOptions",
		Driver:     "atlas",
		Generation: new(int64),
	}
	page := Handle(t.Context(), port, input)
	if page.Error != "" || page.Source != "atlas@"+scope || len(page.Groups) != 1 || len(page.Users) != 1 {
		t.Fatal(page)
	}

	q := query("create")
	q.Title = "Цена"
	q.Group = "2"
	q.Text = "Согласована"
	q.Meeting = &Meeting{
		Responsible: "7",
		Priority:    2,
		Frame:       frame,
		Clip:        clip,
	}
	page = Handle(t.Context(), port, q)
	if page.Error != "" || !page.Changed || page.ID != "37" || writes.Load() != 1 {
		t.Fatal(page, writes.Load())
	}
}

// Строковый accountId сохраняем без потери символов на обоих переходах.
// Чужие форматы номеров проектов и управляющие символы пропускаем.
func TestOpaqueAssignee(t *testing.T) {
	const id = "team:ab-1234"
	port := serve(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/tracker/atlas/context":
			fmt.Fprintf(w, `{"generation":0,"source":"atlas@%s","capabilities":{
				"create":true,"users":true,"projects":true}}`, scope)
		case "/api/tracker/atlas/users":
			fmt.Fprintf(w, `{"users":[{"id":"%s","name":"Анна"},{"id":"a\nb","name":"Лишний"}]}`, id)
		case "/api/tracker/atlas/groups":
			fmt.Fprintf(w, `{"groups":[{"id":"%s","name":"Лишний"},{"id":"5","name":"Группа"}]}`, id)
		case "/api/tracker/atlas/tasks":
			var body map[string]any
			if json.NewDecoder(r.Body).Decode(&body) != nil || body["responsibleId"] != id ||
				body["createdById"] != nil || body["groupId"] != "5" {
				t.Error("Неверное назначение", body)
			}
			fmt.Fprint(w, `{"ok":true,"id":18}`)
		default:
			t.Error("Лишний запрос", r.URL)
		}
	})
	q := query("createOptions")
	page := Handle(t.Context(), port, q)
	if len(page.Users) != 1 || page.Users[0].ID != id || len(page.Groups) != 1 || page.Groups[0].ID != "5" {
		t.Fatal(page)
	}
	q.Kind = "create"
	q.Title = "Проверка"
	q.Group = page.Groups[0].ID
	q.Meeting = &Meeting{Responsible: page.Users[0].ID}
	if result := Handle(t.Context(), port, q); result.ID != "18" || !result.Changed {
		t.Fatal(result)
	}
}

// Проверяем номер поколения и повторное чтение возможностей, даже если
// форма была заполнена в момент, когда драйвер разрешал эти поля.
func TestMeetingRejectsChangedTarget(t *testing.T) {
	port := serve(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/tracker/atlas/context" {
			t.Error("Неожиданная отправка", r.URL)
		}
		fmt.Fprintf(w, `{"generation":0,"source":"atlas@%s","capabilities":{"create":true}}`, scope)
	})
	q := query("create")
	q.Title = "Проверка"
	for _, data := range []Meeting{
		{Frame: "0123456789abcdef/p1-00345s.jpg"},
		{Clip: "0123456789abcdef/p1-00345-030s.mp4"},
		{Responsible: "21"},
		{Creator: "7"},
	} {
		q.Meeting = &data
		if page := Handle(t.Context(), port, q); page.Error != "boardUnsupported" {
			t.Fatal(data, page)
		}
	}
	*q.Generation = 1
	if page := Handle(t.Context(), port, q); page.Error != "expired" {
		t.Fatal(page)
	}
}

// Имена вложений — производные артефакты встречи. Нельзя отправить весь
// оригинал, путь с переходом между каталогами или номер нулевого пользователя.
func TestMeetingInvalidInput(t *testing.T) {
	q := query("create")
	q.Title = "Проверка"
	for _, data := range []Meeting{
		{Frame: "file:///etc/file.jpg"},
		{Clip: "0123456789abcdef/../input.mp4"},
		{Responsible: "0"},
		{Creator: "2.5"},
		{Priority: 3},
		{Priority: -1},
	} {
		q.Meeting = &data
		if page := Handle(t.Context(), 1, q); page.Error != "invalid" {
			t.Fatal(data, page)
		}
	}
}
