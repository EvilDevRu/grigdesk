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

// Activity описывает запуск выбранного чата. Turn — публичный снимок его шагов
// для индикатора: окно, открытое посреди хода, сразу видит текущее действие
// и хронологию, не дожидаясь событий потока.
type Activity struct {
	ChatID  string     `json:"chatId"`
	TurnID  string     `json:"turnId,omitempty"`
	RunID   string     `json:"runId,omitempty"`
	Busy    bool       `json:"busy"`
	Compact bool       `json:"compact"`
	Ready   bool       `json:"ready"`
	Queued  bool       `json:"queued"`
	Turn    *chat.Turn `json:"turn,omitempty"`
}

type receipt struct {
	Accepted  bool
	ChatKey   string
	RunID     string
	MessageID string
	State     string
}

// runRecord — поля одного запуска из /api/chat/active до проекции в окно.
type runRecord struct {
	chat.TurnOutput
	ChatKey   string
	TurnID    string
	RunID     string
	Compact   bool
	ElapsedMs int64
	Steps     []chat.Step
	InTurn    struct {
		RunID     string
		Available bool
	}
}

// readRuns читает общий список запусков и выбирает запись одного чата.
// Сырые шаги остаются внутри ядра: наружу выходит только проекция chat.Window.
func readRuns(ctx context.Context, port int, id string) (protocol int, run *runRecord,
	queued bool, failure string) {
	data, failure := transport.Get(ctx, port, "/api/chat/active")
	if failure != "" {
		return 0, nil, false, failure
	}
	var response struct {
		Protocol int
		Active   []runRecord
		Queued   []struct{ ChatKey string }
	}
	if json.Unmarshal(data, &response) != nil || response.Active == nil {
		return 0, nil, false, "invalid"
	}
	for _, waiting := range response.Queued {
		if waiting.ChatKey == id {
			queued = true
			break
		}
	}
	for i := range response.Active {
		if response.Active[i].ChatKey == id {
			return response.Protocol, &response.Active[i], queued, ""
		}
	}
	return response.Protocol, nil, queued, ""
}

// В Qt отдаём только состояние выбранного чата. Снимки, содержимое сообщений
// и действия остальных запусков не пересекают границу ядра. Начало хода берём
// от серверной длительности: разница часов машин не превращает таймер в выдуманное число.
func loadActivity(ctx context.Context, port int, id string) (*Activity, string) {
	protocol, run, queued, failure := readRuns(ctx, port, id)
	if failure != "" {
		return nil, failure
	}

	status := &Activity{ChatID: id, Queued: queued, Busy: queued}
	if run == nil {
		return status, ""
	}
	status.Busy = true
	status.Compact = run.Compact
	status.TurnID = run.TurnID
	status.RunID = run.RunID
	status.Ready = protocol == 1 && !run.Compact && inTurnID.MatchString(run.RunID) &&
		run.InTurn.Available && run.InTurn.RunID == run.RunID
	if run.RunID != "" {
		started := time.Now().UnixMilli() - max(0, run.ElapsedMs)
		status.Turn = activeTurn(run.RunID, started, run.Steps)
		status.Turn.TurnOutput = run.TurnOutput
	}
	return status, ""
}

// activeTurn пропускает серверное окно шагов через ту же границу, что и поток
// событий. Вывод команд, рассуждения и служебные шаги не показываются.
func activeTurn(runID string, started int64, steps []chat.Step) *chat.Turn {
	var window chat.Window
	for _, step := range steps {
		window.Add(step)
	}
	turn := window.Snapshot(runID, started)
	return &turn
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
