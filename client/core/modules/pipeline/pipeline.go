// Package pipeline читает опубликованный маршрут и управляет выбранной попыткой.
// Имена узлов, журнал и документы не могут сами инициировать запись.
package pipeline

import (
	"context"
	"encoding/json"
	"regexp"
	"time"

	"grigdesk.local/tools/client/core/platform/events"
	"grigdesk.local/tools/client/core/platform/transport"
)

type Query struct {
	Kind         string
	Task         string
	Profile      string
	Attempt      string
	Revision     string
	Closure      *Closure
	Document     string
	Basis        string
	Key          string
	Text         string
	Conversation string
	OperationID  string
	Decision     *int64
	RetryUntil   int64
	Proposal     string
	Target       string
	Question     string
	Option       string
	Provider     string
	Change       *RunnerChange
}

type Page struct {
	Counts     map[string]int      `json:"counts,omitempty"`
	Activity   map[string]Activity `json:"activity,omitempty"`
	Error      string              `json:"error,omitempty"`
	Rows       []Row               `json:"rows,omitempty"`
	Card       *Card               `json:"card,omitempty"`
	Text       string              `json:"text,omitempty"`
	Basis      string              `json:"basis,omitempty"`
	Changes    *Changes            `json:"changes,omitempty"`
	Journal    *Journal            `json:"journal,omitempty"`
	Discussion *Discussion         `json:"discussion,omitempty"`
	Notice     string              `json:"notice,omitempty"`
	Settings   *RunnerOptions      `json:"settings,omitempty"`
	Runners    []string            `json:"runners,omitempty"`
	Retry      *RunnerChange       `json:"retry,omitempty"`
}

var (
	numberPattern       = regexp.MustCompile(`^[1-9][0-9]{0,18}$`)
	profilePattern      = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,63}$`)
	attemptPattern      = regexp.MustCompile(`^a_[a-f0-9]{32}$`)
	keyPattern          = regexp.MustCompile(`^[A-Z][A-Z0-9_]{0,63}$`)
	symbolPattern       = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,63}$`)
	digestPattern       = regexp.MustCompile(`^[a-f0-9]{64}$`)
	visitPattern        = regexp.MustCompile(`^b_[a-f0-9]{32}$`)
	conversationPattern = regexp.MustCompile(`^c_[a-f0-9]{32}$`)
)

func (q Query) path() string {
	return "/api/tasks/" + q.Task
}

func (q Query) addressable() bool {
	return profilePattern.MatchString(q.Profile) && attemptPattern.MatchString(q.Attempt)
}

// Timeout отделяет ожидание решения движка от обычных чтений.
// Сервер успевает сверить журнал после своего таймаута исполнения.
func Timeout(q Query) time.Duration {
	switch q.Kind {
	case "watch":
		return 35 * time.Second
	case "close", "down":
		// После решения движка сервер ждёт профильный скрипт до двух минут.
		return 4 * time.Minute
	case "list", "counts", "activity", "card", "document", "journal", "changes", "discussion":
		return 25 * time.Second
	default:
		return 90 * time.Second
	}
}

// Handle принимает только команды страницы. В примере доступна та же
// навигация, но ввод и решения никогда не покидают память процесса.
func Handle(ctx context.Context, port int, q Query) Page {
	if q.Kind == "watch" && port != 0 {
		return watch(ctx, port)
	}
	if !q.readsQueue() && !numberPattern.MatchString(q.Task) {
		return Page{Error: "invalid"}
	}
	if port == 0 {
		return example(q)
	}

	client := connection{
		ctx:   ctx,
		port:  port,
		Query: q,
	}
	if q.readsQueue() {
		return client.list()
	}

	switch q.Kind {
	case "card":
		return client.card()
	case "runnerOptions":
		return client.runnerSettings()
	case "document", "journal", "changes", "discussion":
		return client.extra()
	case "approve", "reject", "stop", "resume", "close", "down", "answer", "goto", "runnerSave",
		"start", "discuss", "diagnose", "apply", "custom", "retry", "retryAuto", "rebind", "stopArbiter":
		return client.write()
	default:
		return Page{Error: "invalid"}
	}
}

type connection struct {
	ctx  context.Context
	port int
	Query
}

// Платформа ограничивает размер ответа и проверяет сессию.
// Пустой ответ и null не превращаются в пустой список данных.
func (c connection) get(path string, target any) string {
	raw, failure := transport.Get(c.ctx, c.port, path)
	if failure != "" {
		return failure
	}
	if json.Unmarshal(raw, target) != nil || string(raw) == "null" {
		return "invalid"
	}
	return ""
}

// Подписка делит один поток с чатами и доской. На частых событиях
// одно чтение поглощает серию, при тишине снимок проверяем по сроку.
func watch(ctx context.Context, port int) Page {
	wait, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	stream := events.Shared.Subscribe(wait, port, "")
	var burst <-chan time.Time

	for {
		select {
		case <-wait.Done():
			return Page{}
		case <-burst:
			return Page{}
		case event, ok := <-stream:
			if !ok {
				return Page{Error: "offline"}
			}
			if burst == nil && (event.Name == "state-change" || event.Name == "arbiter-live") {
				burst = time.After(750 * time.Millisecond)
			}
		}
	}
}
