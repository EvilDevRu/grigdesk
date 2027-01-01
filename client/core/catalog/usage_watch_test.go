package catalog

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"grigdesk.local/tools/client/core/platform/events"
)

// Только смена активного доступа сбрасывает команды исполнителя в окне.
// Остальные поля и события не должны попасть в сообщение об обновлении.
func TestProviderUpdatePacket(t *testing.T) {
	packet := func(data string) string {
		return string(updatePacket(events.Event{Name: "providers-update", Data: []byte(data)}))
	}
	got := packet(`{"credentials":"custom","extra":"private"}`)
	if got != `{"sync":true,"accessChanged":"custom"}` {
		t.Fatal(got)
	}
	for _, raw := range []string{`{"metadata":"custom"}`, `{"credentials":{}}`, `{"credentials":" "}`} {
		if packet(raw) != `{"sync":true}` {
			t.Fatal(raw)
		}
	}
	if packet(`{"installation":"test"}`) != `{"sync":true,"installation":"test"}` {
		t.Fatal("Потерян исполнитель с изменившейся установкой")
	}
	if updatePacket(events.Event{Name: "providers-usage"}) != nil {
		t.Fatal("Постороннее событие запустило обновление")
	}
}

// Проекция события оставляет только строки оболочки. Служебные сведения
// аккаунта и повреждённые снимки не доходят до окна.
func TestUsageRowsProjection(t *testing.T) {
	data := usageRows(events.Event{Name: "providers-usage", Data: []byte(`{"usage":{
		"codex":{"state":"ok","availableResets":0,"bars":[{"pct":83.5,"label":"quota","windowMinutes":300}],
			"message":"private","action":{"command":"private"}},
		"bad":{"state":"ok","bars":"bad"}
	},"autoRefresh":true}`)})
	if data == nil || strings.Contains(string(data), "private") {
		t.Fatal(string(data))
	}

	var page struct{ Rows readings }
	if json.Unmarshal(data, &page) != nil || len(page.Rows) != 2 ||
		page.Rows["bad"].State != "unavailable" {
		t.Fatal(string(data))
	}
	if stock := page.Rows["codex"].AvailableResets; stock == nil || *stock != 0 {
		t.Fatal("Потерян нулевой запас")
	}
	lines := page.Rows["codex"].Lines
	if len(lines) != 1 || lines[0].Remaining == nil || *lines[0].Remaining != 16.5 {
		t.Fatal(string(data))
	}
	if usageRows(events.Event{Name: "providers-usage", Data: []byte(`{}`)}) != nil {
		t.Fatal("Событие без карты не должно создавать пакет")
	}
}

// Очередь начинает со входа в поток, переживает несколько снимков и требует
// новой подписки после обрыва; явная отмена не ждёт события сервера.
func TestUsageFeed(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	stream := make(chan events.Event, 2)
	ready := make(chan struct{})
	feed := &ProviderFeed{
		ctx:     ctx,
		cancel:  cancel,
		stream:  stream,
		ready:   ready,
		project: usageRows,
	}
	close(ready)
	if packet := string(feed.Next()); packet != `{"sync":true}` {
		t.Fatal(packet)
	}
	stream <- events.Event{Name: "providers-usage", Data: []byte(`{"usage":{}}`)}
	if packet := string(feed.Next()); packet != `{"rows":{}}` {
		t.Fatal(packet)
	}
	close(stream)
	if packet := string(feed.Next()); packet != `{"error":"offline"}` {
		t.Fatal(packet)
	}
	if packet := string(feed.Next()); packet != `{"end":true}` {
		t.Fatal(packet)
	}
}

// События других расширений, одноимённые уведомления и неверные данные
// не должны стирать квоты и менять подписку на прогноз.
func TestResetPackets(t *testing.T) {
	for _, event := range []events.Event{
		{Name: "state-change", Data: []byte(`{"projects":true}`)},
		{Name: "plugin-event", Data: []byte(`{"pluginId":"other","event":"signal","data":{"providerId":"codex"}}`)},
		{Name: "plugin-event", Data: []byte(`{"pluginId":"codex-reset","event":"notification"}`)},
		{
			Name: "plugin-event",
			Data: []byte(`{"pluginId":"codex-reset","event":"signal","data":{"providerId":"qwen"}}`),
		},
		{Name: "providers-usage-other", Data: []byte(`{"usage":{}}`)},
	} {
		if result := usagePacket(event); result != nil {
			t.Fatalf("Пропущено постороннее событие %s", result)
		}
	}

	change := events.Event{Name: "state-change", Data: []byte(`{"plugins":true}`)}
	if string(usagePacket(change)) != `{"resetSync":true}` {
		t.Fatal("Пропущена смена размещения")
	}

	packet := usagePacket(events.Event{Name: "plugin-event", Data: []byte(`{
        "pluginId":"codex-reset","event":"signal","data":{
            "providerId":"codex","source":"stats.example.org","homepage":"https://stats.example.org/",
            "lastReset":{"at":"2025-01-02T03:04:05Z","title":"private"},
            "chance24h":0,"chance48h":112,"combined":{"chance24h":19,"chance48h":40},
            "banked":{"stale":true,"lastGrantAt":"2025-01-02T02:00:00Z"}
        }}`)})
	var page struct{ ResetReport *resetReport }
	if json.Unmarshal(packet, &page) != nil || page.ResetReport == nil ||
		strings.Contains(string(packet), "private") {
		t.Fatal(string(packet))
	}
	row := page.ResetReport
	if row.Source != "stats.example.org" || row.Homepage != "https://stats.example.org/" ||
		row.ResetAt == 0 || row.GrantAt == 0 || row.Stale || !row.GrantStale ||
		row.Forecast.Day == nil || *row.Forecast.Day != 0 || row.Forecast.TwoDays != nil ||
		row.Combined == nil || row.Combined.Day == nil || *row.Combined.Day != 19 {
		t.Fatal(string(packet))
	}
}

// Срок из анонса может следовать за уже подтверждённым сбросом.
// Несвежие и прошедшие сроки не должны оставлять в интерфейсе оценку.
func TestResetDeadline(t *testing.T) {
	future := time.Now().Add(2 * time.Hour).Truncate(time.Second)
	snapshot := resetSnapshot{DeadlineAt: future.Format(time.RFC3339), DeadlineScore: new(93)}
	snapshot.LastReset.At = time.Now().Add(-time.Hour).Format(time.RFC3339)
	row := snapshot.project()
	if row.ResetAt == 0 || row.DeadlineAt != future.UnixMilli() ||
		row.DeadlineScore == nil || *row.DeadlineScore != 93 {
		t.Fatal(row)
	}

	snapshot.DeadlineScore = new(101)
	if row := snapshot.project(); row.DeadlineScore != nil || row.DeadlineAt == 0 {
		t.Fatal(row)
	}
	snapshot.DeadlineScore = new(0)
	if row := snapshot.project(); row.DeadlineScore == nil || *row.DeadlineScore != 0 {
		t.Fatal(row)
	}
	snapshot.Stale = true
	if row := snapshot.project(); row.DeadlineAt != 0 || row.DeadlineScore != nil {
		t.Fatal(row)
	}
	snapshot.Stale = false
	for _, value := range []string{"", "bad", snapshot.LastReset.At} {
		snapshot.DeadlineAt = value
		if row := snapshot.project(); row.DeadlineAt != 0 || row.DeadlineScore != nil {
			t.Fatal(row)
		}
	}
}

// Наблюдение сайта использует тот же таймер, но свою подпись и оценку.
// Явный срок из анонса важнее, даже если пришли сразу оба поля.
func TestResetObservation(t *testing.T) {
	end := time.Now().Add(time.Hour).Truncate(time.Second)
	data := `{"pluginId":"codex-reset","event":"signal","data":{
		"providerId":"codex","deadlineAt":null,"deadlineScore":null,
		"observation":{"endsAt":"` + end.Format(time.RFC3339) + `","score":83}
	}}`
	var page struct{ ResetReport *resetReport }
	packet := resetPacket([]byte(data))

	if json.Unmarshal(packet, &page) != nil || page.ResetReport == nil {
		t.Fatal(string(packet))
	}

	row := page.ResetReport

	if !row.ObservationOnly || row.DeadlineAt != end.UnixMilli() ||
		row.DeadlineScore == nil || *row.DeadlineScore != 83 {
		t.Fatal(string(packet))
	}

	var snapshot resetSnapshot

	snapshot.Observation.EndsAt = end.Format(time.RFC3339)
	snapshot.Observation.Score = new(101)

	if row := snapshot.project(); !row.ObservationOnly || row.DeadlineScore != nil {
		t.Fatal(row)
	}

	snapshot.Observation.Score = new(83)
	snapshot.DeadlineAt = end.Add(time.Minute).Format(time.RFC3339)

	if row := snapshot.project(); row.ObservationOnly || row.DeadlineAt != end.Add(time.Minute).UnixMilli() ||
		row.DeadlineScore != nil {
		t.Fatal(row)
	}

	snapshot.DeadlineAt = ""
	snapshot.Stale = true

	if row := snapshot.project(); row.ObservationOnly || row.DeadlineAt != 0 || row.DeadlineScore != nil {
		t.Fatal(row)
	}

	snapshot.Stale = false

	for _, value := range []string{"", "bad", time.Now().Add(-time.Hour).Format(time.RFC3339)} {
		snapshot.Observation.EndsAt = value

		if row := snapshot.project(); row.ObservationOnly || row.DeadlineAt != 0 || row.DeadlineScore != nil {
			t.Fatal(row)
		}
	}
}

// Источник задаёт только HTTPS-корень с совпадающим именем.
// Ошибку адреса изолируем от корректной статистики.
func TestResetSource(t *testing.T) {
	for _, pair := range [][2]string{
		{"stats.example.org", "https://example.org/"},
		{"example.org", "https://example.org:8080/"},
		{"example.org", "http://example.org/"},
		{"example.org", "https://example.org/?token=private"},
		{"user@example.org", "https://user@example.org/"},
		{"127.0.0.1", "https://127.0.0.1/"},
		{"example.org/#", "https://example.org/#/"},
	} {
		snapshot := resetSnapshot{Source: pair[0], Homepage: pair[1]}
		snapshot.Day = new(25)
		row := snapshot.project()
		if row.Source != "" || row.Homepage != "" || row.Forecast.Day == nil || *row.Forecast.Day != 25 {
			t.Fatal(pair)
		}
	}
}
