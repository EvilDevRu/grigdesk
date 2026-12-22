package chats

import (
	"context"
	"encoding/json"
	"regexp"
	"time"

	"grigdesk.local/tools/client/core/internal/chat"
	"grigdesk.local/tools/client/core/platform/transport"
)

var inTurnID = regexp.MustCompile(`^[A-Za-z0-9_-]{8,80}$`)

type Activity struct {
	ChatID  string `json:"chatId"`
	TurnID  string `json:"turnId,omitempty"`
	RunID   string `json:"runId,omitempty"`
	Busy    bool   `json:"busy"`
	Compact bool   `json:"compact"`
	Ready   bool   `json:"ready"`
	Queued  bool   `json:"queued"`
}

type receipt struct {
	Accepted  bool
	ChatKey   string
	RunID     string
	MessageID string
	State     string
}

// В Qt отдаём только состояние выбранного чата. Снимки, содержимое сообщений
// и действия остальных запусков не пересекают границу ядра.
func loadActivity(ctx context.Context, port int, id string) (*Activity, string) {
	data, failure := transport.Get(ctx, port, "/api/chat/active")
	if failure != "" {
		return nil, failure
	}
	var response struct {
		Protocol int
		Active   []struct {
			ChatKey string
			TurnID  string
			RunID   string
			Compact bool
			InTurn  struct {
				RunID     string
				Available bool
			}
		}
		Queued []struct{ ChatKey string }
	}
	if json.Unmarshal(data, &response) != nil || response.Active == nil {
		return nil, "invalid"
	}

	status := &Activity{ChatID: id}
	for _, queued := range response.Queued {
		if queued.ChatKey == id {
			status.Queued = true
			status.Busy = true
			break
		}
	}
	for _, run := range response.Active {
		if run.ChatKey != id {
			continue
		}
		status.Busy = true
		status.Compact = run.Compact
		status.TurnID = run.TurnID
		status.RunID = run.RunID
		status.Ready = response.Protocol == 1 && !run.Compact && inTurnID.MatchString(run.RunID) &&
			run.InTurn.Available && run.InTurn.RunID == run.RunID
		break
	}
	return status, ""
}

// Уточнение адресовано одному запуску. При пропаже подтверждения разрешено
// читать его квитанцию, но нельзя превращать уточнение в повторный запуск.
func inTurn(ctx context.Context, port int, q Query) Page {
	if port == 0 || !chat.ValidID(q.ChatID) {
		return Page{Error: "invalid"}
	}
	if q.Kind == "active" {
		status, err := loadActivity(ctx, port, q.ChatID)
		return Page{Live: status, Error: err}
	}
	if !inTurnID.MatchString(q.RunID) {
		return Page{Error: "invalid"}
	}
	if q.Kind == "receipt" {
		return readReceipt(ctx, port, q)
	}
	if !q.draft().Valid() {
		return Page{Error: "invalid"}
	}
	if len(q.Text) > 32*1024 {
		return Page{Error: "chatNoteTooLong"}
	}

	live, failure := loadActivity(ctx, port, q.ChatID)
	if failure != "" {
		return Page{Error: failure}
	}
	if !live.Ready || live.RunID != q.RunID {
		return Page{Error: "chatNoteClosed"}
	}
	return sendNote(ctx, port, q)
}

// Ссылки на вложения выдаёт тот же сервер, который проверяет тип картинки.
// Даже если ход завершился во время загрузки, его идентификатор не меняется.
func sendNote(ctx context.Context, port int, q Query) Page {
	q.MessageID = randomID()
	body := object{
		"chatKey":     q.ChatID,
		"targetRunId": q.RunID,
		"messageId":   q.MessageID,
		"text":        q.Text,
		"sentAt":      time.Now().UnixMilli(),
	}
	var attachments []chat.Attachment
	for _, path := range q.Files {
		file, failure := upload(ctx, port, path)
		if failure != "" {
			return Page{Error: failure}
		}
		attachments = append(attachments, file)
	}
	if len(attachments) > 0 {
		body["attachments"] = attachments
	}

	var ack receipt
	failure := write(ctx, port, "POST", "/api/chat/in-turn", body, &ack)
	switch failure {
	case "expired":
		return Page{Error: "chatNoteClosed"}
	case "offline", "invalid":
		return Page{State: "checking", MessageID: q.MessageID}
	case "":
		if !ack.Accepted {
			return Page{State: "checking", MessageID: q.MessageID}
		}
		return ack.result(q)
	default:
		return Page{Error: failure}
	}
}

// Ключ и id сообщения прошли проверку алфавита. При недоступной записи
// исход остаётся неопределённым до подтверждения или исчерпания попыток.
func readReceipt(ctx context.Context, port int, q Query) Page {
	if !inTurnID.MatchString(q.MessageID) {
		return Page{Error: "invalid"}
	}
	path := "/api/chat/in-turn?chatKey=" + q.ChatID + "&ids=" + q.MessageID
	data, err := transport.Get(ctx, port, path)
	if err != "" {
		return Page{Error: err}
	}
	var response struct{ Messages map[string]receipt }
	if json.Unmarshal(data, &response) != nil {
		return Page{Error: "invalid"}
	}
	return response.Messages[q.MessageID].result(q)
}

// Только подтверждённая передача исполнителю позволяет снять черновик.
// Запоздавшая квитанция другого запуска или чата ничего не подтверждает.
func (r receipt) result(q Query) Page {
	state := "checking"
	if r.ChatKey == q.ChatID && r.RunID == q.RunID && r.MessageID == q.MessageID {
		switch r.State {
		case "accepted", "delivering", "forwarded", "consumed", "failed", "unknown":
			state = r.State
		}
	}
	return Page{MessageID: q.MessageID, State: state}
}
