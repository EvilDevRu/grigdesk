package sandboxes

import (
	"context"
	"encoding/json"
	"regexp"
	"strings"
	"time"
	"unicode/utf16"

	"grigdesk.local/tools/client/core/platform/events"
	"grigdesk.local/tools/client/core/platform/transport"
)

type Query struct {
	Kind      string
	Task      string
	Profile   string
	Action    string
	Args      map[string]string
	Revision  string
	Confirmed bool
	Force     bool
	Pipeline  []Stand
}

type output struct {
	Task      string  `json:"task"`
	Action    string  `json:"action"`
	State     string  `json:"state"`
	Text      *string `json:"text"`
	Truncated *bool   `json:"truncated"`
}

type Reply struct {
	Error    string    `json:"error,omitempty"`
	Rows     any       `json:"rows,omitempty"`
	Overview *overview `json:"overview,omitempty"`
	Job      *job      `json:"job,omitempty"`
	Log      *output   `json:"log,omitempty"`
	Changed  bool      `json:"changed,omitempty"`
}

var (
	number   = regexp.MustCompile(`^(?:0|[1-9][0-9]{0,17})$`)
	control  = regexp.MustCompile(`\p{Cc}`)
	failures = map[string]string{
		"bad_profile":         "sandboxProfileError",
		"profile_unknown":     "sandboxProfileError",
		"sandbox_unsupported": "sandboxUnsupported",
		"profile_mismatch":    "sandboxChanged",
		"bad_task":            "sandboxNumberError",
		"bad_action":          "sandboxActionError",
		"action_unknown":      "sandboxActionError",
		"action_unavailable":  "sandboxActionError",
		"bad_args":            "sandboxArgsError",
		"sandbox_missing":     "sandboxChanged",
		"job_missing":         "sandboxLogMissing",
		"sandbox_busy":        "sandboxBusy",
		"job_running":         "sandboxBusy",
		"sandbox_exists":      "sandboxExists",
		"pipeline_owned":      "sandboxOwned",
		"no_free_task":        "sandboxNoNumbers",
		"slots_full":          "sandboxFull",
		"slots_unavailable":   "sandboxNoSlots",
		"tombstoned":          "sandboxChanged",
	}
)

// Timeout ограничивает ожидание общего потока событий. Периодическое чтение
// восстанавливает состояние и после пропущенного уведомления сервера.
func Timeout(q Query) time.Duration {
	if q.Kind == "watch" {
		return 35 * time.Second
	}
	return 15 * time.Second
}

// Handle сохраняет совместимость короткого списка. Полная карточка и команды
// имеют собственные проекции, произвольные HTTP-адреса из QML не принимаются.
func Handle(ctx context.Context, port int, q Query) Reply {
	switch q.Kind {
	case "list":
		page := Load(ctx, port)
		return Reply{
			Rows:  page.Rows,
			Error: page.Error,
		}
	case "watch":
		if port == 0 {
			return Reply{Error: "invalid"}
		}
		return watch(ctx, port)
	case "pipeline":
		return tasks(ctx, port, q.Pipeline)
	case "overview":
	case "log":
		if !taskID.MatchString(q.Task) || (q.Action != "up" && q.Action != "down" && q.Action != "run") {
			return Reply{Error: "invalid"}
		}
		if port != 0 {
			return readLog(ctx, port, q)
		}
	case "up", "down", "run":
		if !q.validWrite() {
			return Reply{Error: "invalid"}
		}
	default:
		return Reply{Error: "invalid"}
	}
	if port == 0 {
		return example.respond(ctx, q, time.Now())
	}

	data, failure := readOverview(ctx, port)
	if failure != "" || q.Kind == "overview" {
		return Reply{
			Overview: data,
			Error:    failure,
		}
	}
	if failure := data.allow(q); failure != "" {
		return Reply{Error: failure}
	}
	return submit(ctx, port, q)
}

// Событие служит сигналом перечитать реестр. Данные в произвольном сообщении
// SSE не подменяют владельца стенда или разрешённые действия в диалоге.
func watch(ctx context.Context, port int) Reply {
	wait, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	stream := events.Shared.Subscribe(wait, port, "sandbox")
	for {
		select {
		case <-wait.Done():
			return Reply{}
		case event, open := <-stream:
			if !open {
				return Reply{Error: "offline"}
			}
			if event.Name == "sandbox-progress" || event.Name == "sandboxes-changed" {
				return Reply{Changed: true}
			}
		}
	}
}

// Хвост журнала относится к последнему заданию по номеру. Если сервер уже
// отдаёт другой вид работы, старый заголовок использовать нельзя.
func readLog(ctx context.Context, port int, q Query) Reply {
	options := transport.Options{ErrorCodes: failures}
	data, failure := transport.Exchange(ctx, port, "GET", endpoint+"/"+q.Task+"/log", nil, options)
	if failure != "" {
		return Reply{Error: failure}
	}
	var log output
	if json.Unmarshal(data, &log) != nil || log.Task != q.Task || log.Action != q.Action ||
		log.Text == nil || log.Truncated == nil ||
		(log.State != "running" && log.State != "done" && log.State != "failed") {
		return Reply{Error: "sandboxLogMissing"}
	}
	return Reply{Log: &log}
}

// Проверяем номер как строку без преобразования в число JavaScript.
// Пустой номер означает автоматический выбор только при создании.
func (q Query) validWrite() bool {
	if !q.Confirmed || !nameID.MatchString(q.Profile) {
		return false
	}
	if q.Kind == "up" {
		return (q.Task == "" || taskID.MatchString(q.Task)) &&
			q.Action == "" && !q.Force && q.Revision == "" && len(q.Args) == 0
	}
	if !taskID.MatchString(q.Task) || len(q.Revision) != 64 {
		return false
	}
	if q.Kind == "down" {
		return q.Action == "" && len(q.Args) == 0
	}
	return nameID.MatchString(q.Action) && !q.Force
}

// Правила повторяют проверку argv профиля на сервере. Длину поля считаем
// в единицах UTF-16, как в манифесте и поле ввода Qt.
func (a action) accepts(values map[string]string) bool {
	used := 0
	for _, field := range a.Args {
		raw, found := values[field.Key]
		if found {
			used++
		}
		value := strings.TrimSpace(raw)
		if value == "" {
			if *field.Required {
				return false
			}
			continue
		}
		if field.Type == "number" && !number.MatchString(value) ||
			field.Type == "text" && (len(utf16.Encode([]rune(value))) > 200 || control.MatchString(value)) {
			return false
		}
	}
	return used == len(values)
}

// Номер в адресе команды не включает профиль. При двух строках с таким
// номером или смене записи просим человека заново проверить выбор.
func (o *overview) allow(q Query) string {
	for _, j := range o.Jobs {
		if j.Task == q.Task && j.State == "running" {
			return "sandboxBusy"
		}
	}
	var target *entry
	for i := range o.Entries {
		if o.Entries[i].Task == q.Task {
			if target != nil {
				return "sandboxChanged"
			}
			target = &o.Entries[i]
		}
	}
	var p *profile
	for i := range o.Profiles {
		if o.Profiles[i].ID == q.Profile {
			p = &o.Profiles[i]
		}
	}
	if q.Kind == "up" {
		if p == nil || !p.Raise {
			return "sandboxUnsupported"
		}
		if target != nil {
			return "sandboxExists"
		}
		return ""
	}
	if target == nil || q.Revision != target.Revision ||
		(target.Profile != "" && target.Profile != q.Profile) {
		return "sandboxChanged"
	}
	if q.Kind == "down" {
		if target.Owner != "manual" {
			return "sandboxOwned"
		}
		known := target.Profile != "" && *target.Removable && target.Reason == ""
		explicit := target.Profile == "" && target.Reason == "unknown_owner"
		if !(known || explicit) || p == nil || !*p.Dismantle {
			return "sandboxUnsupported"
		}
		return ""
	}
	for _, a := range target.Actions {
		if a.ID == q.Action && target.Profile == q.Profile {
			if !a.accepts(q.Args) {
				return "sandboxArgsError"
			}
			return ""
		}
	}
	return "sandboxActionError"
}

// Передаём ровно поля серверной ручки. Подтверждение и локальный отпечаток
// записи остаются в клиенте и не становятся аргументами скрипта.
func (q Query) request() (string, []byte) {
	path := endpoint
	payload := map[string]any{}
	switch q.Kind {
	case "up":
		payload["profile"] = q.Profile
		payload["task"] = nil
		if q.Task != "" {
			payload["task"] = q.Task
		}
	case "down":
		path += "/" + q.Task + "/down"
		payload["profile"] = q.Profile
		payload["force"] = q.Force
	case "run":
		path += "/" + q.Task + "/actions/" + q.Action
		args := map[string]string{}
		for key, raw := range q.Args {
			if value := strings.TrimSpace(raw); value != "" {
				args[key] = value
			}
		}
		payload["args"] = args
	}
	body, _ := json.Marshal(payload)
	return path, body
}

// Потерянный ответ не доказывает, что операция не началась. Не повторяем POST,
// а предлагаем сверить журнал и всегда следом перечитываем реестр из QML.
func submit(ctx context.Context, port int, q Query) Reply {
	path, body := q.request()
	options := transport.Options{
		MIME:       "application/json",
		ErrorCodes: failures,
	}
	data, failure := transport.Exchange(ctx, port, "POST", path, body, options)
	if failure == "offline" || failure == "oversized" || failure == "invalid" {
		return Reply{Error: "sandboxUncertain"}
	}
	if failure != "" {
		return Reply{Error: failure}
	}
	var answer struct {
		Task string
		Job  job
	}
	j := &answer.Job
	if json.Unmarshal(data, &answer) != nil || !j.valid() || j.Task != answer.Task ||
		(q.Task != "" && j.Task != q.Task) || j.Profile != q.Profile || j.Action != q.Kind ||
		(q.Kind == "run" && q.Action != j.ActionID) {
		return Reply{Error: "sandboxUncertain"}
	}
	return Reply{Job: j}
}
