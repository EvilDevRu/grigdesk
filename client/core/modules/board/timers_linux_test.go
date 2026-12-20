//go:build linux && !android

package board

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
)

// Драйвер иногда возвращает таймер только среди созданных задач.
// Нельзя превратить строку без исполнителя в поручение или потерять её адрес.
func TestTimerWithoutAssignee(t *testing.T) {
	var data snapshot
	err := json.Unmarshal([]byte(`{
		"capabilities":{"timer":true},
		"tasks":[],
		"created":[
			{"id":"7","title":"Задача","responsibleId":null,"timerRunning":true},
			{"id":"8","title":"Обычная","responsibleId":null}
		]
	}`), &data)
	if err != nil {
		t.Fatal(err)
	}

	rows, failure := data.rows()
	if failure != "" || len(rows) != 1 || rows[0].ID != "7" || !rows[0].Running || len(rows[0].Roles) != 0 {
		t.Fatalf("Неверная выборка задач с таймером %+v", rows)
	}
}

// Транспорт заголовка получает одну короткую сводку без деталей и личных
// меток. Повторный запрос после команды не должен разделять старое чтение.
func TestTimerSummary(t *testing.T) {
	background := []string{"background", ""}
	requests := make(chan string, len(background))
	port := serve(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" || r.URL.RequestURI() != "/api/trackers/timers" {
			t.Errorf("Неожиданный запрос %s", r.URL)
		}
		requests <- r.Header.Get("X-Grigdesk-Tracker-Refresh")
		fmt.Fprintf(w, `{"timers":[
			{"driver":"atlas","name":"Atlas","source":"atlas@%s","generation":0,
			"id":"12345678901234567890","title":"Сверка","started":17,"elapsed":2},
			{"driver":"beta","source":"beta@%s","generation":1,
			"id":"12345678901234567890","title":"Ответ","key":"B-42"}
		],"unavailable":["other"]}`, scope, scope)
	})

	for _, header := range background {
		page := Handle(t.Context(), port, Query{Kind: "timers", Background: header != ""})
		rows, ok := page.Rows.([]timerRow)
		if page.Error != "" || !ok || len(rows) != 2 || rows[0].ID != "12345678901234567890" ||
			rows[0].Started != 17 || rows[1].Key != "B-42" || rows[1].Source != "beta@"+scope ||
			len(page.Unavailable) != 1 || page.Unavailable[0] != "other" || <-requests != header {
			t.Fatalf("Некорректная сводка %+v", page)
		}
	}
}

// Пустой снимок допустим. Отсутствие контрактных полей, неверный адрес
// или повтор уже выданной строки блокируют управление из заголовка.
func TestTimerSummaryRejectsInvalidAddresses(t *testing.T) {
	row := `{"driver":"atlas","source":"atlas@` + scope + `","generation":0,"id":"9","title":"Задача"}`
	responses := make(chan string, 1)
	port := serve(t, func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, <-responses)
	})
	request := Query{Kind: "timers"}
	responses <- `{"timers":[],"unavailable":[]}`
	encoded, err := json.Marshal(Handle(t.Context(), port, request))
	if err != nil || string(encoded) != `{"rows":[]}` {
		t.Fatal("Потерян пустой снимок", string(encoded), err)
	}

	for _, bad := range []string{
		`{}`,
		`{"timers":[]}`,
		`{"timers":[],"unavailable":["../id"]}`,
		`{"timers":[` + row + "," + row + `],"unavailable":[]}`,
		`{"timers":[` + strings.Replace(row, "atlas@", "beta@", 1) + `],"unavailable":[]}`,
		`{"timers":[` + strings.Replace(row, "generation", "old", 1) + `],"unavailable":[]}`,
		`{"timers":[` + strings.Replace(row, `"9"`, `"-1"`, 1) + `],"unavailable":[]}`,
	} {
		responses <- bad
		if page := Handle(t.Context(), port, request); page.Error != "invalid" || page.Rows != nil {
			t.Fatalf("Принят неверный адрес %s", bad)
		}
	}
}
