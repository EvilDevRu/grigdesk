package chats

import (
	"bytes"
	"context"
	"encoding/json"
	"regexp"
	"strings"

	"grigdesk.local/tools/client/core/internal/chat"
	"grigdesk.local/tools/client/core/platform/transport"
)

var requestVersion = regexp.MustCompile(`^[a-f0-9]{64}$`)

type requestOption struct {
	Label       string `json:"label"`
	Description string `json:"description,omitempty"`
	Value       string `json:"value,omitempty"`
}

type requestField struct {
	Key           string               `json:"key,omitempty"`
	Header        string               `json:"header,omitempty"`
	Question      string               `json:"question"`
	Caption       string               `json:"caption,omitempty"`
	Pictures      []chat.QuestionImage `json:"pictures,omitempty"`
	Hint          string               `json:"hint,omitempty"`
	InputType     string               `json:"inputType,omitempty"`
	Required      bool                 `json:"required,omitempty"`
	MultiSelect   bool                 `json:"multiSelect,omitempty"`
	AllowFreeText *bool                `json:"allowFreeText,omitempty"`
	Options       []requestOption      `json:"options,omitempty"`
}

type requestChoice struct {
	ID    string `json:"id"`
	Label string `json:"label"`
	Kind  string `json:"kind"`
}

type requestHeader struct {
	PID         string         `json:"pid"`
	Version     string         `json:"version"`
	ChatKey     string         `json:"chatKey"`
	ChatTitle   string         `json:"chatTitle"`
	TaskID      string         `json:"taskId,omitempty"`
	Tool        string         `json:"tool,omitempty"`
	Source      string         `json:"source,omitempty"`
	Structured  bool           `json:"structured,omitempty"`
	AcceptsText bool           `json:"acceptsText,omitempty"`
	Actions     []string       `json:"actions,omitempty"`
	Questions   []requestField `json:"questions,omitempty"`
}

type waitingRequest struct {
	requestHeader
	Details   string          `json:"details"`
	Directory string          `json:"directory,omitempty"`
	Reason    string          `json:"reason,omitempty"`
	Choices   []requestChoice `json:"choices,omitempty"`
	Kind      string          `json:"kind"`
}

type requestAnswer struct {
	Key      string   `json:"key,omitempty"`
	Value    any      `json:"value,omitempty"`
	Header   string   `json:"header,omitempty"`
	Question string   `json:"question,omitempty"`
	Selected []string `json:"selected,omitempty"`
	Text     string   `json:"text,omitempty"`
}

// RequestReply допускает только разовое решение или ответы анкеты.
// Версия относится к показанному содержимому, даже если pid уже использован повторно.
type RequestReply struct {
	ExpectedVersion string          `json:"expectedVersion"`
	Allow           *bool           `json:"allow,omitempty"`
	Choice          string          `json:"choice,omitempty"`
	Action          string          `json:"action,omitempty"`
	Answers         []requestAnswer `json:"answers,omitempty"`
}

// Показываем команду, папку и пояснение, даже если сервер прислал другие поля.
// У запроса без команды сохраняем все параметры в подробностях.
func (row *waitingRequest) describeAction(input json.RawMessage) {
	var args struct {
		Command     string
		Cwd         string
		Description string
		Choices     []requestChoice
	}

	_ = json.Unmarshal(input, &args)

	row.Kind = "permission"
	if len(args.Choices) > 0 {
		row.Kind = "choice"
		row.Choices = args.Choices
	}

	if strings.TrimSpace(args.Command) != "" {
		row.Details = args.Command
		row.Directory = args.Cwd
		row.Reason = args.Description

		return
	}

	var out bytes.Buffer

	if json.Indent(&out, input, "", "  ") == nil {
		row.Details = out.String()
	}
}

// У вопроса без полей могут быть собственные команды подтверждения. Обычный
// allow в этом случае не подходит, сервер ждёт action из исходного списка.
func decodeRequest(data json.RawMessage) (waitingRequest, bool) {
	var raw struct {
		requestHeader
		Input  json.RawMessage
		Origin string
		Prompt string
	}

	if json.Unmarshal(data, &raw) != nil || raw.Origin != "" || !chat.ValidID(raw.PID) ||
		!requestVersion.MatchString(raw.Version) {
		return waitingRequest{}, false
	}

	row := waitingRequest{requestHeader: raw.requestHeader}

	if row.Questions != nil {
		row.Kind = "question"
		row.Details = raw.Prompt

		// Только представление для окна. В обычном ответе сервер сверяет
		// исходный текст вопроса, включая ссылки на картинки.
		for i := range row.Questions {
			field := &row.Questions[i]
			field.Caption, field.Pictures = chat.QuestionPictures(field.Question)
		}

		if len(row.Questions) == 0 && row.Structured {
			row.Kind = "confirmation"
		}

		return row, true
	}
	if strings.TrimSpace(row.Tool) == "" || len(raw.Input) == 0 {
		return waitingRequest{}, false
	}

	row.describeAction(raw.Input)

	return row, true
}

// Для чатов не запрашиваем карточки SSH и БД. Их подтверждение привязано
// к сессии другого инструмента и не проходит через маршрут ответа чата.
func waitingRequests(ctx context.Context, port int) Page {
	rows := []waitingRequest{}

	if port == 0 {
		return Page{Rows: rows}
	}

	data, failure := transport.Get(ctx, port, "/api/chat/waiting")

	if failure != "" {
		return Page{Error: failure}
	}

	var reply struct{ Waiting []json.RawMessage }

	if json.Unmarshal(data, &reply) != nil || reply.Waiting == nil {
		return Page{Error: "invalid"}
	}

	for _, item := range reply.Waiting {
		if row, ok := decodeRequest(item); ok {
			rows = append(rows, row)
		}
	}

	return Page{Rows: rows}
}

// POST выполняется один раз. После неоднозначного ответа состояние запроса
// проверит очередное чтение, повторное решение возможно только по нажатию.
func replyToRequest(ctx context.Context, port int, pid string, reply *RequestReply) Page {
	if port == 0 || !chat.ValidID(pid) || reply == nil || !requestVersion.MatchString(reply.ExpectedVersion) {
		return Page{Error: "invalid"}
	}
	if reply.Allow != nil {
		if reply.Action != "" || reply.Answers != nil {
			return Page{Error: "invalid"}
		}
	} else if reply.Choice != "" || (reply.Action == "" && len(reply.Answers) == 0) {
		return Page{Error: "invalid"}
	}

	var result struct{ OK bool }
	failure := write(ctx, port, "POST", "/api/chat/permission/"+pid, reply, &result)

	if failure != "" {
		return Page{Error: failure}
	}
	if !result.OK {
		return Page{Error: "invalid"}
	}

	return Page{}
}
