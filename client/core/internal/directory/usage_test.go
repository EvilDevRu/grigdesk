package directory

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

// Остаток не заменяет неизвестный процент нулём или сотней. Денежным
// ресурсом считается только явный баланс с суммой и кодом валюты.
func TestUsageLines(t *testing.T) {
	row := ReadUsage("codex", json.RawMessage(`{
		"state":"ok","dataCheckedAt":100,"checkedAt":300,
		"bars":[
			{"label":"Сессия (5ч) · Review","windowMinutes":300,"pct":99.99,
			 "resetsAt":"2026-03-15T10:20:30.000Z"},
			{"windowMinutes":10080,"pct":0},
			{"pct":102,"resetsAt":"invalid"},
			{"pct":null},
			{"pct":-1}
		],
		"resources":[
			{"kind":"balance","balance":{"amount":0,"currency":"USD"}},
			{"kind":"balance","balance":{"amount":-0.42,"currency":"CNY"}},
			{"kind":"balance","balance":{"amount":100,"currency":"invalid"}},
			{"kind":"balance","balance":{"currency":"USD"}},
			{"summary":"USD 100","balance":{"amount":100,"currency":"USD"}}
		]
	}`))

	lines := row.Lines
	if len(lines) != 7 || row.MeasuredAt != 100 || row.Stale {
		t.Fatal(row)
	}

	reset := time.Date(2026, 3, 15, 10, 20, 30, 0, time.UTC).UnixMilli()
	if lines[0].Period != "fiveHours" || lines[0].Label != "Review" || lines[0].ResetsAt != reset ||
		lines[1].Period != "week" || lines[2].ResetsAt != 0 {
		t.Fatal(lines)
	}
	for i, want := range []float64{0.01, 100, 0} {
		if lines[i].Remaining == nil || *lines[i].Remaining != want {
			t.Errorf("Ожидался остаток %v в строке %d", want, i)
		}
	}
	for _, line := range lines[3:] {
		if line.Remaining != nil {
			t.Error("Лишний процент", line)
		}
	}
	if lines[5].Currency != "USD" || *lines[5].Amount != 0 ||
		lines[6].Currency != "CNY" || *lines[6].Amount != -0.42 {
		t.Fatal(lines)
	}
}

// Кредиты Tripo приходят готовой строкой, включая резерв. Не передаём
// ссылку пополнения, произвольные сведения об аккаунте и чужие ресурсы.
func TestUsageCredits(t *testing.T) {
	const summary = "0 кредитов · 2 в резерве"
	data := json.RawMessage(`{"state":"ok","resources":[
		{"key":"credits","summary":"0 кредитов · 2 в резерве","tone":"bad",
		 "controls":[{"kind":"link","href":"private"}]},
		{"key":"account","summary":"private"},
		{"key":"credits","summary":"  "}
	]}`)
	row := ReadUsage("tripo", data)
	encoded, err := json.Marshal(row)
	if err != nil || strings.Contains(string(encoded), "private") || len(row.Lines) != 1 {
		t.Fatal("Недопустимый состав сведений о кредитах")
	}
	line := row.Lines[0]
	if line.Credits != summary || !line.Depleted || line.Amount != nil || line.Remaining != nil {
		t.Fatal(line)
	}
	if len(ReadUsage("other", data).Lines) != 0 {
		t.Fatal("Заголовок ресурса не определяет формат другого исполнителя")
	}
}

// Сбой проверки не переносит дату удачного результата. Устаревший контракт
// без времени успешного ответа не получает вымышленного срока действия.
func TestUsageFreshness(t *testing.T) {
	sample := ReadUsage("one", json.RawMessage(`{
		"state":"rate_limited","checkedAt":800,"dataCheckedAt":750,
		"lastSuccessfulAt":500,"pollIntervalMs":100,"retryAt":1000
	}`))
	if !sample.Stale || sample.MeasuredAt != 500 || sample.ExpiresAt != 700 || sample.RetryAt != 1000 {
		t.Fatal(sample)
	}

	unknown := ReadUsage("one", json.RawMessage(`{"state":"ok","checkedAt":123,"lastSuccessfulAt":null}`))
	if !unknown.Stale || unknown.MeasuredAt != 0 || unknown.ExpiresAt != 0 {
		t.Fatal(unknown)
	}

	old := ReadUsage("one", json.RawMessage(`{"state":"ok","checkedAt":123}`))
	if old.Stale || old.MeasuredAt != 123 || old.ExpiresAt != 0 {
		t.Fatal(old)
	}

	tokens := ReadUsage("one", json.RawMessage(`{"state":"unsupported","checkedAt":0,"lastTurnTokens":{}}`))
	if tokens.State == "unsupported" || tokens.MeasuredAt != 0 {
		t.Fatal("Проверка квоты заблокирована статистикой токенов")
	}
}

// Периоды прежних версий остаются читаемыми. Нельзя переименовывать лимит
// внешнего исполнителя по совпадению ключа или по числу минут.
func TestUsagePeriods(t *testing.T) {
	for _, test := range []struct {
		id, key, period string
	}{
		{"claude", "five_hour", "fiveHours"},
		{"claude", "weekly_scoped_opus", "week"},
		{"kimi", "kimi:8:5:hour", "fiveHours"},
		{"kimi", "kimi:7:1:week", "week"},
		{"kimi", "kimi:monthTotal", "month"},
		{"glm", "zai:mcp", "monthlyMcp"},
		{"qwen", "qwencloud-month", "month"},
		{"external", "zai:mcp", ""},
	} {
		bar := usageBar{Key: test.key}
		if result := bar.period(test.id); result != test.period {
			t.Errorf("Исполнитель %s, ключ %s, период %s", test.id, test.key, result)
		}
	}

	other := usageBar{
		WindowMinutes: 300,
		Label:         "Custom · external",
	}
	if line := other.line("external"); line.Period != "" || line.Label != other.Label {
		t.Fatal(line)
	}
}
