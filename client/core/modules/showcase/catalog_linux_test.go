//go:build linux && !android

package showcase

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"

	"grigdesk.local/tools/client/core/internal/testserver"
)

// В окне нужны названия, ограничения и проверенные ссылки. Внутренние
// адреса и поля заданий не пересекают границу JSON для интерфейса.
func TestCatalog(t *testing.T) {
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		if path != base {
			t.Errorf("Неизвестный путь %s", path)
			return
		}
		fmt.Fprintf(w, `{
            "projects":[
                {"id":"%s","title":"Раньше","updatedAt":"2025-01-01","sceneCount":0},
                {"id":"%s","title":"Позже","updatedAt":"2025-03-01","sceneCount":1}
            ],
            "targets":[
                {"ref":{"kind":"project","id":"shop"},"label":"Витрина",
                 "status":"ready","viewUrl":"hidden"},
                {"ref":{"kind":"sandbox","id":"9900100000000000000"},"status":"blocked",
                 "reason":"Нет доступа","serviceHost":"hidden","viewPort":8080}
            ],
            "buildRuns":[{"id":"%s","projectId":"%s","state":"running","details":"hidden"}],
            "limits":{"maxTotalSeconds":20}
        }`, film, job, job, film)
	})

	p := Handle(t.Context(), port, Query{Kind: "list"})
	list := p.Overview
	if p.Error != "" || list == nil || len(list.Projects) != 2 || list.Projects[0].ID != job ||
		list.Limits.Seconds != 20 || len(list.Runs) != 1 || list.Runs[0].ProjectID != film ||
		len(list.Targets) != 2 || list.Targets[1].Reason != "Нет доступа" ||
		list.Targets[1].Ref.ID != "9900100000000000000" {
		t.Fatal(p)
	}

	raw, err := json.Marshal(p)
	if err != nil || strings.Contains(string(raw), "hidden") || strings.Contains(string(raw), "8080") {
		t.Fatal("Лишние данные в проекции каталога")
	}
}

// Движок по умолчанию поддерживает смену скорости. Явная возможность
// диктора имеет приоритет, а недоступные и неоднозначные голоса исключены.
func TestVoices(t *testing.T) {
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		if path != base+"/voices" {
			t.Error(path)
		}
		io.WriteString(w, `{"engines":[
            {"id":"local","name":"Локальный","kind":"local","voices":[
                {"id":"v1","name":"Ирина","language":"ru","available":true},
                {"id":"v2","available":true,"capabilities":{"pace":false}},
                {"id":"v3","available":false},
                {"id":"bad:value","available":true}]},
            {"id":"cloud","kind":"cloud","pace":false,"voices":[
                {"id":"v4","available":true,"capabilities":{"pace":true}},
                {"id":"v5","available":true}]}
        ]}`)
	})

	p := Handle(t.Context(), port, Query{Kind: "voices"})
	v := p.Voices
	if p.Error != "" || len(v) != 4 || v[0].ID != "local:v1" || !v[0].Pace || v[0].Cloud ||
		v[0].Language != "ru" || v[1].Pace || v[1].Name != "v2" || !v[2].Cloud ||
		!v[2].Pace || v[3].Pace {
		t.Fatal(p)
	}
}

// Другой проект не должен получить команду по одному лишь номеру сборки.
// Если опрос вернул терминальное состояние, клиент сразу показывает итог.
func TestCancelOwnership(t *testing.T) {
	for _, check := range []struct{ owner, state, reason string }{
		{job, "running", "invalid"},
		{film, "succeeded", ""},
		{film, "cancelling", ""},
	} {
		port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
			if path != base+"/builds/"+job {
				t.Error(path)
			}
			fmt.Fprintf(w, `{"run":{"id":"%s","projectId":"%s","state":"%s"}}`,
				job, check.owner, check.state)
		})
		p := Handle(t.Context(), port, Query{Kind: "cancel", ID: film, RunID: job})
		if p.Error != check.reason || (p.Error == "" && (p.Run == nil || p.Run.State != check.state)) {
			t.Error(check, p)
		}
	}
}

// Изменение голоса и названия не подменяет ранее заданный пустой источник.
// Каждая запись использует принятую редакцию, повторное подключение явно выбрано.
func TestUpdateSavedDraft(t *testing.T) {
	var count atomic.Int32
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		step := count.Add(1)
		title := "Выбор даты"
		if step >= 3 {
			title = "Новые даты"
		}
		if step == 1 {
			if r.Method != "GET" || r.URL.Path != base+"/"+film {
				t.Error(r.Method, r.URL.Path)
			}
		} else {
			var body struct {
				Revision int32 `json:"expectedRevision"`
				Ref      Ref
				Title    string
				VoiceRef string
			}
			if r.Method != "PUT" || json.NewDecoder(r.Body).Decode(&body) != nil ||
				body.Revision != step-1 {
				t.Error(r.Method, body)
			}
			switch step {
			case 2:
				if r.URL.Path != base+"/"+film+"/target" || body.Ref != (Ref{"sandbox", "12"}) {
					t.Error(r.URL.Path, body)
				}
			case 3:
				if r.URL.Path != base+"/"+film || body.Title != title {
					t.Error(r.URL.Path, body)
				}
			case 4:
				if r.URL.Path != base+"/"+film+"/voice" || body.VoiceRef != "local:v1" {
					t.Error(r.URL.Path, body)
				}
			default:
				t.Error("Лишняя правка", r.URL.Path)
			}
		}
		raw := strings.Replace(response(int(step), steps), "Выбор даты", title, 1)
		io.WriteString(w, strings.TrimSuffix(raw, "}")+`,"source":{"taskId":null,"note":""}}`)
	})

	q := Query{
		Kind:     "save",
		ID:       film,
		Revision: 1,
		Form: &Form{
			Title:     "Новые даты",
			Target:    &Ref{"sandbox", "12"},
			Reconnect: true,
			VoiceRef:  "local:v1",
		},
	}
	p := Handle(t.Context(), port, q)
	if p.Error != "" || count.Load() != 4 || p.Project == nil || p.Project.Revision != 4 {
		t.Fatal(p)
	}
}

// При неожиданной смене цели у только что созданного проекта не вызываем
// разбор на другом стенде. Карточка остаётся для сверки и ручного выбора.
func TestWrongTarget(t *testing.T) {
	var count atomic.Int32
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		if count.Add(1) != 1 || r.Method != "POST" || r.URL.Path != base {
			t.Error(r.Method, r.URL.Path)
		}
		io.WriteString(w, response(1, "[]"))
	})
	q := Query{
		Kind: "prepare",
		Form: &Form{Title: "Выбор даты", Target: &Ref{"sandbox", "13"}},
	}
	p := Handle(t.Context(), port, q)
	if p.Error != "filmTargetMissing" || p.Project == nil || p.Project.ID != film {
		t.Fatal(p)
	}
}
