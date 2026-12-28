package catalog

import (
	"context"
	"encoding/json"
	"regexp"
	"time"

	"grigdesk.local/tools/client/core/platform/api"
)

type odds struct {
	Day     *int `json:"chance24h"`
	TwoDays *int `json:"chance48h"`
}

type resetReport struct {
	Source          string `json:"source,omitempty"`
	Homepage        string `json:"homepage,omitempty"`
	DeadlineAt      int64  `json:"deadlineAt,omitempty"`
	DeadlineScore   *int   `json:"deadlineScore,omitempty"`
	ObservationOnly bool   `json:"observationOnly,omitempty"`
	ResetAt         int64  `json:"resetAt,omitempty"`
	GrantAt         int64  `json:"grantAt,omitempty"`
	Stale           bool   `json:"stale"`
	GrantStale      bool   `json:"grantStale"`
	Forecast        odds   `json:"forecast"`
	Combined        *odds  `json:"combined,omitempty"`
}

// Отключённое размещение скрывает статистику даже у работающего плагина.
// Отказ каталога не должен запускать дополнительный запрос к расширению.
func resetEnabled(ctx context.Context, port int) (bool, string) {
	var catalog struct {
		Plugins []struct {
			ID            string
			Enabled       bool
			Compatibility struct{ Status string }
			Placements    []struct {
				Slot    string
				Enabled bool
			}
		}
	}
	if reason := api.Read(ctx, port, "/api/plugins", nil, &catalog); reason != "" {
		return false, reason
	}

	for _, plugin := range catalog.Plugins {
		if plugin.ID != "codex-reset" || !plugin.Enabled || plugin.Compatibility.Status == "incompatible" {
			continue
		}
		for _, placement := range plugin.Placements {
			if placement.Slot == "provider.popover.after-bars" {
				return placement.Enabled, ""
			}
		}
	}
	return false, ""
}

func eventTime(value string, now time.Time) int64 {
	at, err := time.Parse(time.RFC3339, value)
	if err != nil || at.After(now) || at.UnixMilli() <= 0 {
		return 0
	}
	return at.UnixMilli()
}

func (o *odds) validate() {
	if o.Day != nil && (*o.Day < 0 || *o.Day > 100) {
		o.Day = nil
	}
	if o.TwoDays != nil && (*o.TwoDays < 0 || *o.TwoDays > 100) {
		o.TwoDays = nil
	}
}

// ResetForecast читает только кэш плагина. В окно уходят даты, числа
// и проверенный адрес источника без текста публикаций и данных аккаунтов.
func ResetForecast(ctx context.Context, port int) api.Page[*resetReport] {
	var page api.Page[*resetReport]
	if port == 0 {
		page.Rows = &resetReport{
			DeadlineAt:    demoResetTime.Add(17 * time.Hour).UnixMilli(),
			DeadlineScore: new(93),
			ResetAt:       demoResetTime.UnixMilli(),
			GrantAt:       demoResetTime.Add(-48 * time.Hour).UnixMilli(),
			Forecast:      odds{new(8), new(19)},
			Combined:      &odds{new(16), new(32)},
		}
		return page
	}

	enabled, reason := resetEnabled(ctx, port)
	if !enabled {
		page.Error = reason
		return page
	}

	var snapshot resetSnapshot
	page.Error = api.Read(ctx, port, "/api/ext/codex-reset/status", nil, &snapshot)
	if page.Error != "" {
		return page
	}
	if snapshot.API != 1 || snapshot.PluginID != "codex-reset" || snapshot.ProviderID != "codex" {
		page.Error = "invalid"
		return page
	}

	page.Rows = snapshot.project()
	return page
}

type resetSnapshot struct {
	Source        string
	Homepage      string
	PluginID      string
	API           int
	ProviderID    string
	DeadlineAt    string
	DeadlineScore *int
	Observation   struct {
		EndsAt string
		Score  *int
	}
	LastReset struct{ At string }
	Stale     bool
	odds
	Combined *odds
	Banked   struct {
		LastGrantAt string
		Stale       bool
	}
}

// Адрес источника ограничен главной страницей HTTPS. Подпись и адрес
// обязаны совпадать, без реквизитов, портов, фрагментов и параметров.
var sourceDomain = regexp.MustCompile(`^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$`)

// Один фильтр для /status и signal. Некорректная ссылка не лишает
// пользователя даты события и допустимых значений прогноза.
func (snapshot resetSnapshot) project() *resetReport {
	snapshot.odds.validate()
	if snapshot.Combined != nil {
		snapshot.Combined.validate()
	}
	now := time.Now()
	report := &resetReport{
		ResetAt:    eventTime(snapshot.LastReset.At, now),
		GrantAt:    eventTime(snapshot.Banked.LastGrantAt, now),
		Stale:      snapshot.Stale,
		GrantStale: snapshot.Banked.Stale,
		Forecast:   snapshot.odds,
		Combined:   snapshot.Combined,
	}

	// У таймера одно основание. Конец наблюдения с собственной оценкой
	// берём только при отсутствии объявленного срока общего сброса.
	at, score := snapshot.DeadlineAt, snapshot.DeadlineScore
	observing := at == "" && snapshot.Observation.EndsAt != ""

	if observing {
		at, score = snapshot.Observation.EndsAt, snapshot.Observation.Score
	}

	deadline, err := time.Parse(time.RFC3339, at)

	if !snapshot.Stale && err == nil && deadline.After(now) {
		report.DeadlineAt = deadline.UnixMilli()
		report.ObservationOnly = observing

		if score != nil && *score >= 0 && *score <= 100 {
			report.DeadlineScore = score
		}
	}

	if len(snapshot.Source) <= 253 && sourceDomain.MatchString(snapshot.Source) &&
		snapshot.Homepage == "https://"+snapshot.Source+"/" {
		report.Source = snapshot.Source
		report.Homepage = snapshot.Homepage
	}
	return report
}

// Только штатное событие Codex Reset содержит полный снимок v1.
// Вложенные тексты, сторонние события и уведомления в QML не попадают.
func resetPacket(data []byte) []byte {
	var envelope struct {
		PluginID string
		Event    string
		Data     resetSnapshot
	}
	if json.Unmarshal(data, &envelope) != nil || envelope.PluginID != "codex-reset" ||
		envelope.Event != "signal" || envelope.Data.ProviderID != "codex" {
		return nil
	}
	packet, err := json.Marshal(struct {
		Report *resetReport `json:"resetReport"`
	}{envelope.Data.project()})
	if err != nil {
		return nil
	}
	return packet
}
