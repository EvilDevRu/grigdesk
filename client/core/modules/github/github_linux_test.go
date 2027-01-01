//go:build linux && !android

package github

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

var policyID = "ghpol1:" + strings.Repeat("a", 64)

const other = `{"configured":true,"connection":"connected","repositoryId":"23","fullName":"shop/docs"}`

// Экрану нужны только имя репозитория и публичное состояние. Сбой очереди
// блокирует переключение приёма, но не закрывает доступ к правилу.
func TestOverview(t *testing.T) {
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		switch path {
		case statusPath:
			fmt.Fprint(w, strings.TrimSuffix(sampleStatus, "}")+`,"token":"hidden","reason":"hidden"}`)
		case rulesPath:
			w.Write(sampleRules)
		case "/api/inbox/status":
			w.WriteHeader(http.StatusNotFound)
		default:
			t.Error("Лишний запрос", path)
		}
	})
	page := Handle(t.Context(), port, Query{Kind: "list"})
	data, _ := json.Marshal(page)
	if page.Error != "" || page.Channel != nil || page.Project != "mayak-web" ||
		page.Fingerprint != policyID || page.TaskKind != "bug" || bytes.Contains(data, []byte("hidden")) {
		t.Fatal(string(data))
	}
}

// До подтверждения вебхука у страницы нет правила для редактирования.
// Чтение статуса проходит без попыток подключения или создания вебхука.
func TestDisconnected(t *testing.T) {
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		if path != statusPath {
			t.Error("Лишний запрос", path)
		}
		fmt.Fprint(w, `{"configured":false,"connection":"disconnected","reason":"github_callback_invalid"}`)
	})
	page := Handle(t.Context(), port, Query{Kind: "list"})
	if page.Error != "" || page.Status == nil || *page.Status.Configured ||
		page.Status.Reason != "githubCallback" || page.Fingerprint != "" {
		t.Fatal(page)
	}
}

// Даже с корректной версией неизвестное участие не означает паузу.
// Рабочее правило на экране остаётся доступно для проверки.
func TestUnknownIntake(t *testing.T) {
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		switch path {
		case statusPath:
			fmt.Fprint(w, sampleStatus)
		case rulesPath:
			w.Write(sampleRules)
		case "/api/inbox/status":
			fmt.Fprint(w, `{"channels":[{"id":"github","plugin":"enabled","connection":"connected",
				"activationVersion":1,"participation":"unknown"}]}`)
		default:
			t.Error("Лишний запрос", path)
		}
	})
	page := Handle(t.Context(), port, Query{Kind: "list"})
	if page.Channel != nil || page.Project != "mayak-web" || page.Error != "" {
		t.Fatal(page)
	}
}

// Меняем репозиторий между чтениями. Нельзя показать чужое правило
// или применить старое подтверждение включения и выключения приёма.
func TestChangedOwner(t *testing.T) {
	var statuses atomic.Int32
	port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
		switch path {
		case statusPath:
			if statuses.Add(1) == 1 {
				fmt.Fprint(w, sampleStatus)
			} else {
				fmt.Fprint(w, other)
			}
		case rulesPath:
			w.Write(sampleRules)
		case "/api/inbox/status":
			fmt.Fprint(w, `{"channels":[]}`)
		default:
			t.Error("Лишний запрос", path)
		}
	})
	for _, kind := range []string{"list", "save", "activate", "deactivate"} {
		q := Query{Kind: kind, RepositoryID: "12", Project: "new", TaskKind: "wish",
			ExpectedPolicyFingerprint: policyID, ActivationVersion: new(int64)}
		page := Handle(t.Context(), port, q)
		if page.Error != "githubChanged" || page.Status != nil || page.Project != "" {
			t.Fatal(kind, page)
		}
	}
}

// Пустой список разрешает создание правила, но не включение приёма.
// Устаревший отпечаток, повреждённый ответ и демо закрывают запись.
func TestMissingRule(t *testing.T) {
	q := Query{Kind: "activate", RepositoryID: "12", ActivationVersion: new(int64),
		Project: "shop", TaskKind: "bug", ExpectedPolicyFingerprint: policyID}
	for _, rules := range []string{"[]", "null", `[{"repositoryId":"23","project":"p","kind":"bug"}]`} {
		port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
			if path != rulesPath {
				t.Error("Лишний запрос", path)
			}
			fmt.Fprintf(w, `{"rules":%s,"policyFingerprint":"%s"}`, rules, policyID)
		})
		if Handle(t.Context(), port, q).Error == "" {
			t.Error("Включение без правила", rules)
		}
		stale := q
		stale.Kind, stale.ExpectedPolicyFingerprint = "save", "ghpol1:"+strings.Repeat("b", 64)
		if Handle(t.Context(), port, stale).Error == "" {
			t.Error("Устаревшая форма", rules)
		}
	}
	if Handle(t.Context(), 0, q).Error == "" {
		t.Error("Запись в демо")
	}
}

// Правило изменяет проект и тип. Настройки доски и автоматического
// создания задач сохраняются. Поиск агентами нельзя включить через эту форму.
func TestSave(t *testing.T) {
	const extra = `"b24":{"responsibleId":7,"groupId":null,"priority":2},
		"autoTask":{"enabled":true,"minConfidence":0.8,"maxPerDay":3}`
	const row = `{"repositoryId":"12","project":"shop","kind":"wish",` + extra + `}`
	var writes atomic.Int32
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "GET " + statusPath:
			fmt.Fprint(w, sampleStatus)
		case "GET " + rulesPath:
			fmt.Fprintf(w, `{"policyFingerprint":"%s","rules":[{"repositoryId":"12","project":"old",
				"kind":"bug","agentSearch":true,%s}]}`, policyID, extra)
		case "PUT " + rulesPath:
			writes.Add(1)
			body, _ := io.ReadAll(r.Body)
			var want bytes.Buffer
			json.Compact(&want, []byte(`{"expectedPolicyFingerprint":"`+policyID+`","repositoryId":"12",`+
				`"rules":[`+row+`]}`))
			if !bytes.Equal(body, want.Bytes()) || r.Header.Get("Origin") != "http://"+r.Host {
				t.Errorf("Неожиданный запрос %s", body)
			}
			fmt.Fprint(w, `{"ok":true,"rules":[`+row+`]}`)
		default:
			t.Error("Лишний запрос", r.Method, r.URL)
		}
	})
	q := Query{Kind: "save", RepositoryID: "12", Project: "shop", TaskKind: "wish",
		ExpectedPolicyFingerprint: policyID}
	if page := Handle(t.Context(), port, q); page.Error != "" || writes.Load() != 1 {
		t.Fatal(page)
	}
}

// TestSaveConflict удерживает прежнюю версию формы до PUT. При конфликте
// или отказе старого сервера клиент показывает причину и не повторяет запись.
func TestSaveConflict(t *testing.T) {
	for _, scenario := range []struct {
		name   string
		stale  bool
		legacy bool
		code   string
		want   string
	}{
		{name: "до чтения", stale: true, want: "githubChanged"},
		{name: "во время статуса", code: "github_rules_stale_policy", want: "githubChanged"},
		{name: "удалённый проект", code: "tombstoned", want: "githubProjectGone"},
		{name: "прежний сервер", legacy: true, want: "githubRulesUpgrade"},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			newer := "ghpol1:" + strings.Repeat("b", 64)
			version := policyID
			if scenario.stale {
				version = newer
			}
			var status, writes atomic.Int32
			port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
				switch r.Method + " " + r.URL.Path {
				case "GET " + rulesPath:
					fmt.Fprint(w, strings.ReplaceAll(string(sampleRules), policyID, version))
				case "GET " + statusPath:
					status.Add(1)
					fmt.Fprint(w, sampleStatus)
				case "PUT " + rulesPath:
					writes.Add(1)
					var body map[string]json.RawMessage
					if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
						t.Error(err)
					}
					expected := string(body["expectedPolicyFingerprint"])
					if expected == "" {
						fmt.Fprintf(w, `{"ok":true,"rules":%s}`, body["rules"])
						return
					}
					if expected != `"`+policyID+`"` {
						t.Errorf("Передана другая версия: %s", expected)
					}
					if scenario.legacy {
						w.WriteHeader(http.StatusBadRequest)
						fmt.Fprint(w, `{"error":"invalid_request"}`)
						return
					}
					w.WriteHeader(http.StatusConflict)
					fmt.Fprintf(w, `{"error":%q}`, scenario.code)
				default:
					t.Error("Лишний запрос", r.Method, r.URL)
				}
			})
			q := Query{Kind: "save", RepositoryID: "12", Project: "shop", TaskKind: "wish",
				ExpectedPolicyFingerprint: policyID}
			if page := Handle(t.Context(), port, q); page.Error != scenario.want {
				t.Errorf("Получено %q, ожидалось %q", page.Error, scenario.want)
			}
			wantRequests := int32(1)
			if scenario.stale {
				wantRequests = 0
			}
			if status.Load() != wantRequests || writes.Load() != wantRequests {
				t.Errorf("Запросы статуса и записи: %d и %d", status.Load(), writes.Load())
			}
		})
	}
}

// Нулевая версия допустима при первом включении. Сервер получает только её.
// Ответ другого канала не подтверждает запись и не вызывает повтор команды.
func TestIntake(t *testing.T) {
	var posts atomic.Int32
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "GET " + statusPath:
			fmt.Fprint(w, sampleStatus)
		case "GET " + rulesPath:
			w.Write(sampleRules)
		case "POST /api/inbox/channels/github/activate":
			posts.Add(1)
			body, _ := io.ReadAll(r.Body)
			if string(body) != `{"activationVersion":0}` {
				t.Error(string(body))
			}
			fmt.Fprint(w, `{"channel":{"id":"telegram"},"activation":{"participation":"active"}}`)
		case "POST /api/inbox/channels/github/deactivate":
			posts.Add(1)
			w.WriteHeader(http.StatusConflict)
			fmt.Fprint(w, `{"error":"stale_activation"}`)
		default:
			t.Error("Лишний запрос", r.Method, r.URL)
		}
	})
	q := Query{Kind: "activate", RepositoryID: "12", ExpectedPolicyFingerprint: policyID,
		ActivationVersion: new(int64)}
	if page := Handle(t.Context(), port, q); page.Error != "tgUncertain" {
		t.Fatal(page)
	}
	q.Kind, q.ExpectedPolicyFingerprint = "deactivate", ""
	if page := Handle(t.Context(), port, q); page.Error != "githubChanged" || posts.Load() != 2 {
		t.Fatal(page)
	}
}
