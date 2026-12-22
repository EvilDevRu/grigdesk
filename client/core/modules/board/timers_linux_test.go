//go:build linux && !android

package board

import (
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"sync/atomic"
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
			{"id":"8","title":"Обычная","responsibleId":null},
			{"id":"9","title":"Нет сведений","responsibleId":null,"timerKnown":false}
		]
	}`), &data)
	if err != nil {
		t.Fatal(err)
	}

	rows, failure := data.rows()
	if failure != "" || len(rows) != 2 || rows[0].ID != "7" || !rows[0].Running || len(rows[0].Roles) != 0 ||
		rows[1].ID != "9" || rows[1].TimerKnown || len(rows[1].Roles) != 0 {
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

// До появления сводки сервер отвечает 404. Используем только снимки включённых
// досок с учётом времени, без логотипов, личных данных и инициализации просмотра.
func TestTimersWithoutSummary(t *testing.T) {
	for _, header := range []string{"background", ""} {
		port := serve(t, func(w http.ResponseWriter, r *http.Request) {
			if r.Method != "GET" {
				t.Error("Лишняя запись при чтении таймеров", r.URL)
			}

			switch r.URL.Path {
			case "/api/trackers/timers":
				w.WriteHeader(http.StatusNotFound)
				fmt.Fprint(w, `{"error":"not_found"}`)
			case "/api/trackers":
				fmt.Fprintf(w, `{"drivers":[
					{"id":"atlas","name":"Atlas","generation":0,"capabilities":{"timer":true},
					 "logoUrl":"/api/trackers/atlas/logo/%s"},
					{"id":"beta","generation":7,"capabilities":{"timer":true}},
					{"id":"plain","generation":1},{"id":"off","generation":2,"capabilities":{"timer":true}}
				],"enabledIds":["beta","plain","atlas"],"activeIds":["atlas","beta","plain"]}`, scope)
			case "/api/tracker/atlas/dashboard", "/api/tracker/beta/dashboard":
				driver := strings.Split(r.URL.Path, "/")[3]
				generation := map[string]string{"atlas": "0", "beta": "7"}[driver]
				if r.Header.Get("X-GrigDesk-Tracker-Generation") != generation ||
					r.Header.Get("X-GrigDesk-Tracker-Refresh") != header {
					t.Error("Не переданы поколение или режим обновления", driver)
				}
				fmt.Fprintf(w, `{"trackerId":"%s","generation":%s,"source":"%s@%s",
					"capabilities":{"timer":true},"tasks":[{"id":2,"title":"Закрыта"}],
					"created":[{"id":"77","title":" Сборка ","responsibleId":null,"timerRunning":true,
					 "timerStartedAt":"123.5","timerElapsed":14,"key":" T-77 "}],
					"auditor":[{"id":77,"title":"Повтор","timerRunning":true}]}`,
					driver, generation, driver, scope)
			default:
				t.Error("Лишний запрос", r.URL)
			}
		})

		page := Handle(t.Context(), port, Query{Kind: "timers", Background: header != ""})
		rows, ok := page.Rows.([]timerRow)
		if !ok || page.Error != "" || len(page.Unavailable) != 0 || len(rows) != 2 {
			t.Fatalf("Не получены таймеры двух досок %+v", page)
		}
		if rows[0].Generation == nil || rows[1].Generation == nil ||
			rows[0].Driver != "beta" || *rows[0].Generation != 7 || rows[1].Name != "Atlas" ||
			rows[1].Source != "atlas@"+scope || *rows[1].Generation != 0 || rows[1].ID != "77" ||
			rows[1].Title != "Сборка" || rows[1].Key != "T-77" || rows[1].Started != 123 || rows[1].Elapsed != 14 {
			t.Fatalf("Потерян адрес или время задачи %+v", rows)
		}
	}
}

// Если учёт не поддерживает ни одна включённая доска, показывать нечего.
// Не повторяем запрос каталога и не загружаем списки задач без таймеров.
func TestTimersWithoutTracking(t *testing.T) {
	var catalogs atomic.Int32
	port := serve(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/trackers/timers":
			w.WriteHeader(http.StatusNotFound)
		case "/api/trackers":
			catalogs.Add(1)
			fmt.Fprint(w, `{"drivers":[{"id":"plain","generation":1}],"enabledIds":["plain"]}`)
		default:
			t.Error("Лишний запрос", r.URL)
		}
	})

	page := Handle(t.Context(), port, Query{Kind: "timers"})
	encoded, err := json.Marshal(page)
	if err != nil || string(encoded) != `{"rows":[]}` || catalogs.Load() != 1 {
		t.Fatal("Пустая сводка", string(encoded), err, catalogs.Load())
	}
}

// Устаревший ответ не даёт права ставить на паузу задачу нового владельца.
// Неполные сведения о других таймерах остаются явным предупреждением.
func TestTimersWithoutSummaryIncomplete(t *testing.T) {
	var catalogs atomic.Int32
	port := serve(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/trackers/timers":
			http.NotFound(w, r)
		case "/api/trackers":
			fmt.Fprintf(w, `{"drivers":[
				{"id":"atlas","generation":0,"capabilities":{"timer":true}},
				{"id":"changed","generation":%d,"capabilities":{"timer":true}},
				{"id":"down","generation":2,"capabilities":{"timer":true}},
				{"id":"idle","generation":2,"capabilities":{"timer":true}}
			],"enabledIds":["atlas","changed","down","idle"],"activeIds":["atlas","changed","down"]}`,
				catalogs.Add(1))
		case "/api/tracker/atlas/dashboard":
			fmt.Fprintf(w, `{"trackerId":"atlas","generation":0,"source":"atlas@%s",
				"capabilities":{"timer":true},"tasks":[{"id":7,"title":"А","timerRunning":true},
				{"id":8,"title":"Б","timerKnown":false,"timerRunning":true}]}`, scope)
		case "/api/tracker/changed/dashboard":
			fmt.Fprintf(w, `{"trackerId":"changed","generation":1,"source":"changed@%s",
				"capabilities":{"timer":true},"tasks":[{"id":7,"title":"В","timerRunning":true}]}`, scope)
		case "/api/tracker/down/dashboard":
			w.WriteHeader(http.StatusServiceUnavailable)
		default:
			t.Error("Лишний запрос", r.URL)
		}
	})

	page := Handle(t.Context(), port, Query{Kind: "timers"})
	rows, ok := page.Rows.([]timerRow)
	if !ok || page.Error != "" || len(rows) != 1 || rows[0].Driver != "atlas" || rows[0].ID != "7" ||
		!slices.Equal(page.Unavailable, []string{"atlas", "changed", "down", "idle"}) {
		t.Fatalf("Ошибочная частичная сводка %+v", page)
	}
}

// Отказ в доступе, смена поколения и сетевой сбой запрещают дальнейшее
// чтение. Код из тела ответа не может заменить фактический HTTP-статус.
func TestTimerSummaryFailure(t *testing.T) {
	for status, want := range map[int]string{
		401: "access",
		403: "access",
		409: "expired",
		410: "expired",
		503: "offline",
	} {
		port := serve(t, func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/api/trackers/timers" {
				t.Error("Лишний запрос после отказа", status, r.URL)
			}
			w.WriteHeader(status)
			fmt.Fprint(w, `{"error":"not_found","statusCode":404}`)
		})
		page := Handle(t.Context(), port, Query{Kind: "timers"})
		if page.Error != want || page.Rows != nil {
			t.Fatalf("Код %d подменён сводкой %+v", status, page)
		}
	}
}
