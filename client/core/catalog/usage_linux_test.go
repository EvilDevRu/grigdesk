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

	"grigdesk.local/tools/client/core/internal/testserver"
)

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
			"codex":{"state":"ok","bars":[{"pct":83.5,"label":"quota","windowMinutes":300}],
				"message":"private","action":{"command":"private"}},
			"other":{"state":"ok","resources":[{"label":"private","summary":"private"}]},
			"bad":{"state":"ok","bars":"bad"}
		},"autoRefresh":true}`)
	})

	cached := Usage(t.Context(), port, UsageQuery{Kind: "list"})
	if cached.Error != "" || len(cached.Rows) != 3 || cached.Rows["bad"].State != "unavailable" {
		t.Fatal(cached)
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
