//go:build linux && !android

package catalog

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"grigdesk.local/tools/client/core/internal/testserver"
)

// Стартовая проверка активная и без адреса: сервер сам решает, мерить ли
// устаревшие квоты по своей политике автообновления. Идентификатор запрещён.
func TestUsageStartupCheck(t *testing.T) {
	var calls atomic.Int32
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		if calls.Add(1) != 1 || r.Method != "GET" || r.URL.RequestURI() != "/api/providers/usage" {
			t.Errorf("Ожидалось активное чтение без cached, получено %s %s", r.Method, r.URL)
		}
		io.WriteString(w, `{"usage":{"codex":{"state":"ok",
			"bars":[{"pct":20,"label":"quota","windowMinutes":300}]}},"autoRefresh":true}`)
	})

	page := Usage(t.Context(), port, UsageQuery{Kind: "check"})
	if calls.Load() != 1 || page.Error != "" || len(page.Rows) != 1 {
		t.Fatal(page)
	}
	if Usage(t.Context(), port, UsageQuery{Kind: "check", ProviderID: "codex"}).Error != "invalid" ||
		calls.Load() != 1 {
		t.Fatal("Стартовая проверка с идентификатором не отклонена")
	}
	if UsageTimeout(UsageQuery{Kind: "check"}) != time.Minute {
		t.Fatal("Стартовая проверка должна жить по сроку ручной")
	}
}

// Вход в панель не должен инициировать опрос вендоров даже при включённой
// автоматике. Повторная проверка отдаёт оболочке только запрошенную строку.
func TestUsageRequests(t *testing.T) {
	var calls atomic.Int32
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		switch calls.Add(1) {
		case 1:
			if r.Method != "GET" || r.URL.RequestURI() != "/api/providers/usage?cached=1" {
				t.Errorf("Ожидалось пассивное чтение, получено %s %s", r.Method, r.URL)
			}
		case 2:
			body, _ := io.ReadAll(r.Body)
			if r.Method != "POST" || r.URL.RequestURI() != "/api/providers/usage/refresh" ||
				r.Header.Get("Content-Type") != "application/json" || r.Header.Get("Origin") != "http://"+r.Host ||
				string(body) != `{"providerId":"codex"}` {
				t.Error("Неверная адресная проверка")
			}
		default:
			t.Error("Лишний сетевой запрос")
		}

		io.WriteString(w, `{"usage":{
			"codex":{"state":"ok","availableResets":2,"bars":[{"pct":83.5,"label":"quota","windowMinutes":300}],
				"message":"private","action":{"command":"private"}},
			"other":{"state":"ok","resources":[{"label":"private","summary":"private"}]},
			"bad":{"state":"ok","bars":"bad"}
		},"autoRefresh":true}`)
	})

	cached := Usage(t.Context(), port, UsageQuery{Kind: "list"})
	if cached.Error != "" || len(cached.Rows) != 3 || cached.Rows["bad"].State != "unavailable" {
		t.Fatal(cached)
	}

	if stock := cached.Rows["codex"].AvailableResets; stock == nil || *stock != 2 {
		t.Fatal("Пропал личный запас из кэша")
	}
	raw, err := json.Marshal(cached)
	if err != nil || bytes.Contains(raw, []byte("private")) {
		t.Fatal("Оболочка получила служебные сведения аккаунта")
	}

	fresh := Usage(t.Context(), port, UsageQuery{
		Kind:       "refresh",
		ProviderID: "codex",
	})
	lines := fresh.Rows["codex"].Lines
	if calls.Load() != 2 || fresh.Error != "" || len(fresh.Rows) != 1 || len(lines) != 1 ||
		lines[0].Remaining == nil || *lines[0].Remaining != 16.5 {
		t.Fatal(fresh)
	}
}

// Пустой кэш, повреждённый ответ и отказ сервера имеют разный смысл.
// Даже при сбое POST клиент не повторяет запрос и не подставляет демоданные.
func TestUsageFailures(t *testing.T) {
	var calls atomic.Int32
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		switch calls.Add(1) {
		case 1:
			io.WriteString(w, `{"usage":{}}`)
		case 2:
			io.WriteString(w, `{}`)
		case 3:
			w.WriteHeader(http.StatusBadGateway)
		default:
			t.Error("Повторный запрос после отказа")
		}
	})

	for _, query := range []UsageQuery{
		{},
		{Kind: "refresh"},
		{Kind: "list", ProviderID: "claude"},
		{Kind: "refresh", ProviderID: " codex"},
		{Kind: "refresh", ProviderID: strings.Repeat("x", 129)},
	} {
		if Usage(t.Context(), port, query).Error != "invalid" || calls.Load() != 0 {
			t.Fatal("Не отклонена команда", query)
		}
	}

	list := UsageQuery{Kind: "list"}
	if page := Usage(t.Context(), port, list); page.Error != "" || page.Rows == nil || len(page.Rows) != 0 {
		t.Fatal(page)
	}
	if page := Usage(t.Context(), port, list); page.Error != "invalid" {
		t.Fatal(page)
	}

	refresh := UsageQuery{
		Kind:       "refresh",
		ProviderID: "codex",
	}
	if page := Usage(t.Context(), port, refresh); page.Error != "offline" || calls.Load() != 3 {
		t.Fatal(page)
	}
}

// Прогноз пассивный и не передаёт остальное содержимое плагина.
// Отключение размещения останавливает запрос статуса.
func TestResetForecast(t *testing.T) {
	var enabled atomic.Bool
	var calls atomic.Int32
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/plugins":
			io.WriteString(w, `{"plugins":[{"id":"codex-reset","enabled":true,
                "placements":[{"slot":"provider.popover.after-bars","enabled":`)
			if enabled.Load() {
				io.WriteString(w, "true")
			} else {
				io.WriteString(w, "false")
			}
			io.WriteString(w, `}]}]}`)
		case "/api/ext/codex-reset/status":
			calls.Add(1)
			io.WriteString(w, `{"pluginId":"codex-reset","api":1,"providerId":"codex",
                "lastReset":{"at":"2025-01-02T03:04:05Z","title":"private"},
                "chance24h":0,"chance48h":101,"combined":{"chance24h":17,"chance48h":30},
                "banked":{"stale":true,"lastGrantAt":"2999-01-02T03:04:05Z"}}`)
		default:
			t.Error(r.URL)
		}
	})
	if page := ResetForecast(t.Context(), port); page.Error != "" || page.Rows != nil || calls.Load() != 0 {
		t.Fatal(page)
	}
	enabled.Store(true)
	page := ResetForecast(t.Context(), port)
	row := page.Rows
	if page.Error != "" || row == nil || row.ResetAt == 0 || !row.GrantStale || row.GrantAt != 0 ||
		row.Stale || row.Forecast.Day == nil || *row.Forecast.Day != 0 || row.Forecast.TwoDays != nil ||
		row.Combined == nil || row.Combined.TwoDays == nil || *row.Combined.TwoDays != 30 ||
		calls.Load() != 1 {
		t.Fatal(page.Error, row)
	}
}
