// Package video работает с серверными заданиями распознавания. Файлы выбирает
// пользователь на устройстве, а для разбора сервер принимает только номера заданий.
package video

import (
	"context"
	"encoding/json"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"grigdesk.local/tools/client/core/platform/transport"
)

type Query struct {
	Kind   string
	JobID  string
	JobIDs []string
	Hint   string
	At     float64
	Window int
	Name   string
}

type Page struct {
	Error     string    `json:"error,omitempty"`
	Model     string    `json:"model,omitempty"`
	JobID     string    `json:"jobId,omitempty"`
	Status    string    `json:"status,omitempty"`
	Progress  *progress `json:"progress,omitempty"`
	Duration  float64   `json:"duration,omitempty"`
	Segments  []segment `json:"segments,omitempty"`
	Tasks     []draft   `json:"tasks,omitempty"`
	Truncated bool      `json:"truncated,omitempty"`
	Clip      *clip     `json:"clip,omitempty"`
	Image     string    `json:"image,omitempty"`
}

type progress struct {
	Done  float64 `json:"done"`
	Total float64 `json:"total"`
}

type segment struct {
	Start float64 `json:"start"`
	End   float64 `json:"end"`
	Text  string  `json:"text"`
}

var jobID = regexp.MustCompile(`^[A-Za-z0-9_-]{1,96}$`)

var failures = map[string]string{
	"plugin_disabled":       "videoDisabled",
	"no_model":              "videoNoModel",
	"unknown_model":         "videoNoModel",
	"unsafe_model_provider": "videoUnsafe",
	"unsupported_speed":     "prefSpeedUnavailable",
	"registry_failed":       "videoModelFailure",
	"executor_unavailable":  "videoModelFailure",
	"run_failed":            "videoModelFailure",
	"bad_plan":              "videoBadPlan",
	"empty_transcript":      "videoNoSpeech",
	"not_found":             "videoExpired",
	"not_ready":             "videoNotReady",
}

// Timeout даёт модели и нарезке отдельный срок. Обычный опрос не держит
// занятой очередь клиента во время долгой серверной расшифровки.
func Timeout(q Query) time.Duration {
	switch q.Kind {
	case "plan":
		return 10 * time.Minute
	case "clip":
		return 3 * time.Minute
	}
	return 20 * time.Second
}

// Handle выбирает ручку до формирования адреса. Демо изолировано от сети,
// ответы реального подключения никогда не дополняются данными примера.
func Handle(ctx context.Context, port int, q Query) Page {
	switch q.Kind {
	case "settings":
		if port == 0 {
			return Page{Model: "GrigDesk Demo"}
		}
		return settings(ctx, port)
	case "status":
		if !jobID.MatchString(q.JobID) {
			return Page{Error: "invalid"}
		}
	case "plan", "clip":
		if !validMeeting(q) {
			return Page{Error: "invalid"}
		}
	case "frame":
		return frameImage(ctx, port, q.Name)
	default:
		return Page{Error: "invalid"}
	}
	if port == 0 {
		return example(q)
	}
	switch q.Kind {
	case "status":
		raw, failure := transport.Exchange(ctx, port, "GET", "/api/media/ingest/"+q.JobID,
			nil, transport.Options{ErrorCodes: failures})
		if failure != "" {
			return Page{Error: failure}
		}
		return status(raw)
	case "plan":
		payload := map[string]any{
			"jobIds": q.JobIDs,
			"hint":   q.Hint,
		}
		return post(ctx, port, "plan-tasks", payload, plan)
	default:
		payload := map[string]any{
			"jobIds": q.JobIDs,
			"at":     q.At,
			"window": q.Window,
		}
		return post(ctx, port, "clip", payload, cut)
	}
}

// Проверяем порядок и уникальность частей до отправки платного запроса.
// Повтор одного задания сдвинул бы таймкоды следующих файлов.
func validMeeting(q Query) bool {
	if len(q.JobIDs) == 0 || len(q.JobIDs) > 12 || utf8.RuneCountInString(q.Hint) > 2000 {
		return false
	}
	seen := map[string]bool{}
	for _, id := range q.JobIDs {
		if !jobID.MatchString(id) || seen[id] {
			return false
		}
		seen[id] = true
	}
	return q.Kind != "clip" || q.At >= 0 && q.Window >= 5 && q.Window <= 60
}

// Модель нужна только для предложения черновиков. Настройки остальных
// плагинов, ключи провайдеров и произвольные поля ответа в окно не попадают.
func settings(ctx context.Context, port int) Page {
	data, failure := transport.Get(ctx, port, "/api/plugins")
	if failure != "" {
		return Page{Error: failure}
	}
	var result struct {
		Plugins []struct {
			ID      string
			Enabled bool
			Values  struct{ TriageModel json.RawMessage }
		}
	}
	if json.Unmarshal(data, &result) != nil || result.Plugins == nil {
		return Page{Error: "invalid"}
	}
	for _, item := range result.Plugins {
		if item.ID == "video" && item.Enabled {
			var ref struct{ Provider, Model string }
			if json.Unmarshal(item.Values.TriageModel, &ref) != nil || ref.Model == "" {
				return Page{}
			}
			return Page{Model: strings.TrimPrefix(ref.Provider+"/"+ref.Model, "/")}
		}
	}
	return Page{Error: "videoDisabled"}
}

// Коды отказов известны клиенту. Сообщения распознавателя с именами файлов
// и трассировками процессов остаются на сервере.
func status(raw []byte) Page {
	type incoming struct {
		Start *float64
		End   *float64
		Text  *string
	}
	var job struct {
		Status   string
		Progress *progress
		Result   *struct {
			Duration   float64
			Transcript struct{ Segments []incoming }
		}
	}
	if json.Unmarshal(raw, &job) != nil {
		return Page{Error: "invalid"}
	}

	switch job.Status {
	case "running":
		if p := job.Progress; p != nil && (p.Done < 0 || p.Total <= 0) {
			job.Progress = nil
		}
		return Page{
			Status:   job.Status,
			Progress: job.Progress,
		}
	case "failed":
		return Page{
			Status: job.Status,
			Error:  "videoRecognitionFailed",
		}
	case "done":
		if job.Result == nil || job.Result.Transcript.Segments == nil {
			return Page{Error: "invalid"}
		}
		values := job.Result.Transcript.Segments
		rows := make([]segment, len(values))
		for i, s := range values {
			if s.Start == nil || s.End == nil || s.Text == nil ||
				*s.Start < 0 || *s.End < *s.Start || i > 0 && *s.Start < rows[i-1].Start {
				return Page{Error: "invalid"}
			}
			rows[i] = segment{
				Start: *s.Start,
				End:   *s.End,
				Text:  *s.Text,
			}
		}
		// Сдвиг следующей части обязан совпасть с collectMeetingParts, включая
		// тишину после последней реплики и запасной вариант без длительности.
		length := max(0, job.Result.Duration)
		if length == 0 && len(rows) > 0 {
			length = rows[len(rows)-1].End
		}
		return Page{
			Status:   job.Status,
			Duration: length,
			Segments: rows,
		}
	}
	return Page{Error: "invalid"}
}
