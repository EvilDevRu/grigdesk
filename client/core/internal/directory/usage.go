package directory

import (
	"encoding/json"
	"math"
	"regexp"
	"strings"
	"time"
)

// В оболочку передаём значения замера и подписи окон. Сведения об аккаунте,
// команды входа, ссылки и управление подпиской остаются на сервере.
type Usage struct {
	AvailableResets *int        `json:"availableResets,omitempty"`
	State           string      `json:"state"`
	MeasuredAt      int64       `json:"measuredAt,omitempty"`
	ExpiresAt       int64       `json:"expiresAt,omitempty"`
	RetryAt         int64       `json:"retryAt,omitempty"`
	Stale           bool        `json:"stale"`
	Lines           []UsageLine `json:"lines"`
}

type UsageLine struct {
	Period    string   `json:"period,omitempty"`
	Label     string   `json:"label,omitempty"`
	Remaining *float64 `json:"remaining,omitempty"`
	ResetsAt  int64    `json:"resetsAt,omitempty"`
	Amount    *float64 `json:"amount,omitempty"`
	Currency  string   `json:"currency,omitempty"`
	Credits   string   `json:"credits,omitempty"`
	Depleted  bool     `json:"depleted,omitempty"`
}

type usageBar struct {
	Key           string
	Label         string
	WindowMinutes int
	Pct           *float64
	ResetsAt      string
}

type usageResource struct {
	Key     string
	Kind    string
	Summary string
	Tone    string
	Balance struct {
		Amount   *float64
		Currency string
	}
}

var currencyCode = regexp.MustCompile("^[A-Z]{3}$")

// У подписок есть старые снимки без длительности и месяцы переменной длины.
// Сопоставляем известные окна, сохраняя исходные подписи внешних исполнителей.
func (b usageBar) period(id string) string {
	switch strings.ToLower(id) {
	case "kimi":
		if b.Key == "kimi:monthTotal" {
			return "month"
		}
		if b.WindowMinutes == 0 && strings.HasPrefix(b.Key, "kimi:") {
			switch {
			case strings.HasSuffix(b.Key, ":5:hour"):
				return "fiveHours"
			case strings.HasSuffix(b.Key, ":1:week"):
				return "week"
			}
		}
	case "claude":
		if b.WindowMinutes == 0 {
			switch {
			case b.Key == "session", b.Key == "five_hour":
				return "fiveHours"
			case b.Key == "weekly_all", b.Key == "seven_day", strings.HasPrefix(b.Key, "weekly_scoped"):
				return "week"
			}
		}
	case "glm":
		if b.Key == "zai:mcp" {
			return "monthlyMcp"
		}
		if !strings.HasPrefix(b.Key, "zai:") {
			return ""
		}
	case "qwen":
		if b.Key == "qwencloud-month" || b.Key == "alibaba-perBillMonth" {
			return "month"
		}
	case "codex":
	default:
		return ""
	}

	switch b.WindowMinutes {
	case 300:
		return "fiveHours"
	case 10080:
		return "week"
	}
	return ""
}

// Процент на сервере обозначает расход. Ноль остатка достоверен только
// при известном расходе, пустое или ошибочное значение остаётся без полосы.
func (b usageBar) line(id string) UsageLine {
	line := UsageLine{
		Period: b.period(id),
		Label:  b.Label,
	}

	if line.Period != "" {
		_, line.Label, _ = strings.Cut(b.Label, " · ")
	}
	if b.Pct != nil && *b.Pct >= 0 {
		left := math.Round((100-min(100, *b.Pct))*100) / 100
		line.Remaining = &left
	}
	if reset, err := time.Parse(time.RFC3339, b.ResetsAt); err == nil {
		line.ResetsAt = reset.UnixMilli()
	}

	return line
}

// ReadUsage различает время попытки и время последнего успешного замера.
// Срок в два интервала действует только для нового контракта свежести.
func ReadUsage(id string, data json.RawMessage) Usage {
	var source struct {
		State            string
		CheckedAt        int64
		DataCheckedAt    int64
		LastTurnTokens   json.RawMessage
		LastSuccessfulAt json.RawMessage
		PollIntervalMs   int64
		RetryAt          int64
		Stale            bool
		Bars             []usageBar
		Resources        []usageResource
		AvailableResets  json.RawMessage
	}

	if json.Unmarshal(data, &source) != nil || source.State == "" {
		return Usage{State: "unavailable"}
	}

	// Сервер добавляет статистику хода до первого замера с техническим
	// состоянием unsupported. Из такой строки всё ещё можно запросить квоту.
	if source.State == "unsupported" && source.CheckedAt == 0 && len(source.LastTurnTokens) > 0 {
		return Usage{}
	}

	result := Usage{
		State:      source.State,
		MeasuredAt: source.DataCheckedAt,
		Stale:      source.Stale || source.State != "ok",
		RetryAt:    source.RetryAt,
	}

	var count *int
	if json.Unmarshal(source.AvailableResets, &count) == nil && count != nil && *count >= 0 {
		result.AvailableResets = count
	}

	if len(source.LastSuccessfulAt) > 0 {
		var stamp int64
		if json.Unmarshal(source.LastSuccessfulAt, &stamp) != nil || stamp <= 0 {
			result.Stale = true
			result.MeasuredAt = 0
		} else {
			interval := source.PollIntervalMs
			if interval <= 0 {
				interval = (5 * time.Minute).Milliseconds()
			}
			result.MeasuredAt = stamp
			result.ExpiresAt = stamp + 2*interval
		}
	} else if result.MeasuredAt == 0 && !result.Stale {
		result.MeasuredAt = source.CheckedAt
	}

	for _, bar := range source.Bars {
		result.Lines = append(result.Lines, bar.line(id))
	}

	for _, resource := range source.Resources {
		// Tripo возвращает готовую подпись с резервом. Не разбираем текст как деньги
		// и не передаём в окно другие ресурсы, ссылки или действия из кабинета.
		if id == "tripo" && resource.Key == "credits" && strings.TrimSpace(resource.Summary) != "" {
			result.Lines = append(result.Lines, UsageLine{
				Credits:  resource.Summary,
				Depleted: resource.Tone == "bad",
			})
			continue
		}

		balance := resource.Balance
		if resource.Kind == "balance" && balance.Amount != nil && currencyCode.MatchString(balance.Currency) {
			result.Lines = append(result.Lines, UsageLine{
				Amount:   balance.Amount,
				Currency: balance.Currency,
			})
		}
	}

	return result
}
