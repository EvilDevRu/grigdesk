// Package board обслуживает раздел задач Qt. Выбор поставщика и его
// учётной записи остаётся на сервере, окно работает с проверенной проекцией.
package board

import (
	"context"
	"encoding/json"
	"net/url"
	"regexp"
	"strings"
	"time"

	"grigdesk.local/tools/client/core/platform/events"
	"grigdesk.local/tools/client/core/platform/transport"
)

type Query struct {
	Kind       string
	Driver     string
	Source     string
	Generation *int64
	ID         string
	Background bool
	GroupsOnly bool
	Title      string
	Text       string
	Group      string
	Item       string
	Value      bool
	Meeting    *Meeting
}

type Capabilities struct {
	Create      bool `json:"create"`
	Projects    bool `json:"projects"`
	Users       bool `json:"users"`
	Attachments bool `json:"attachments"`
	Timer       bool `json:"timer"`
	Complete    bool `json:"complete"`
	Renew       bool `json:"renew"`
	Review      bool `json:"review"`
	Comments    bool `json:"comments"`
	Checklist   bool `json:"checklist"`
}

type identity struct {
	Source       string       `json:"source"`
	Generation   *int64       `json:"generation"`
	Capabilities Capabilities `json:"capabilities"`
}

type Page struct {
	Unavailable  []string      `json:"unavailable,omitempty"`
	Error        string        `json:"error,omitempty"`
	Rows         any           `json:"rows,omitempty"`
	Groups       []Group       `json:"groups,omitempty"`
	Users        []Group       `json:"users,omitempty"`
	Default      string        `json:"default,omitempty"`
	Source       string        `json:"source,omitempty"`
	Capabilities *Capabilities `json:"capabilities,omitempty"`
	Task         *Task         `json:"task,omitempty"`
	Personal     *Personal     `json:"personal,omitempty"`
	Analysis     *Analysis     `json:"analysis,omitempty"`
	ID           string        `json:"id,omitempty"`
	Changed      bool          `json:"changed,omitempty"`
}

var (
	driverPattern = regexp.MustCompile(`^[a-z][a-z0-9]*(-[a-z0-9]+)*$`)
	scopePattern  = regexp.MustCompile(`^[a-f0-9]{64}$`)
	numberPattern = regexp.MustCompile(`^[1-9][0-9]{0,19}$`)
)

func validDriver(id string) bool {
	return len(id) <= 41 && driverPattern.MatchString(id) && id != "own"
}

func validSource(driver, source string) bool {
	id, scope, ok := strings.Cut(source, "@")
	return ok && id == driver && scopePattern.MatchString(scope)
}

func (q Query) prefix() string {
	return "/api/tracker/" + q.Driver
}

func (q Query) path() string {
	return q.prefix() + "/task/" + q.ID
}

// Timeout оставляет внешнему драйверу время на чтение страниц и проверку
// профиля. Ожидание события заканчивается раньше общего срока команды.
func Timeout(q Query) time.Duration {
	if q.Kind == "catalog" {
		return 15 * time.Second
	}
	return 45 * time.Second
}

// Handle проверяет адрес до обращения к сети. Снимок и параметры новой задачи
// определяют источник, последующие команды обязаны передавать его полностью.
func Handle(ctx context.Context, port int, q Query) Page {
	switch q.Kind {
	case "timers":
		if port == 0 {
			return exampleTimers()
		}
		return timers(ctx, port, q.Background)
	case "catalog":
		if port == 0 {
			return exampleCatalog()
		}
		rows, main, failure := catalog(ctx, port, true)
		return Page{Rows: rows, Default: main, Error: failure}
	case "shelfList":
		return shelfList(ctx, port)
	case "watch":
		if port == 0 {
			return Page{Error: "invalid"}
		}
		return watch(ctx, port)
	case "list", "createOptions", "groups", "create":
	case "detail", "comments", "analysis", "favorite", "shelf", "seen", "check", "comment",
		"start", "pause", "stop", "complete", "renew", "approve", "disapprove", "analyze":
		if !numberPattern.MatchString(q.ID) {
			return Page{Error: "invalid"}
		}
	default:
		return Page{Error: "invalid"}
	}
	if !q.validInput() || !validDriver(q.Driver) || q.Generation == nil || *q.Generation < 0 {
		return Page{Error: "invalid"}
	}
	if q.Kind != "list" && q.Kind != "createOptions" && !validSource(q.Driver, q.Source) {
		return Page{Error: "invalid"}
	}
	if port == 0 {
		return example(q)
	}
	if q.Kind == "list" {
		return dashboard(ctx, port, q)
	}
	if q.Kind == "createOptions" {
		return createOptions(ctx, port, q)
	}

	caps, failure := confirm(ctx, port, q)
	if failure != "" {
		return Page{Error: failure}
	}
	if !caps.permits(q.Kind) || !q.canAssign(caps) {
		return Page{Error: "boardUnsupported"}
	}
	switch q.Kind {
	case "detail", "comments", "groups", "analysis":
		return readCard(ctx, port, q, caps)
	default:
		return write(ctx, port, q)
	}
}

// Пакет сообщает поддержку команды, а итоговый допуск определяет сам
// трекер при исполнении. Неизвестные команды запрещены по умолчанию.
func (c Capabilities) permits(kind string) bool {
	switch kind {
	case "detail", "analysis", "analyze", "favorite", "seen", "shelf":
		return true
	case "groups":
		return c.Create && c.Projects
	case "create":
		return c.Create
	case "complete":
		return c.Complete
	case "renew":
		return c.Renew
	case "approve", "disapprove":
		return c.Review
	case "start", "pause", "stop":
		return c.Timer
	case "check":
		return c.Checklist
	case "comments", "comment":
		return c.Comments
	}
	return false
}

// Перед записью и чтением карточки заново проверяем владельца.
// Изменение основной доски не перенаправляет запрос к соседнему драйверу.
func confirm(ctx context.Context, port int, q Query) (Capabilities, string) {
	current, failure := loadIdentity(ctx, port, q)
	if failure != "" {
		return Capabilities{}, failure
	}
	if current.Source != q.Source {
		return Capabilities{}, "expired"
	}
	return current.Capabilities, ""
}

// Контекст не требует загрузки всех карточек. Справочники и отправка задачи
// обязаны относиться к тому же поколению, которое выбрали в каталоге.
func loadIdentity(ctx context.Context, port int, q Query) (identity, string) {
	var current identity
	failure := readJSON(ctx, port, q.prefix()+"/context", transport.Options{}, &current)
	if failure != "" {
		return identity{}, failure
	}
	if !validSource(q.Driver, current.Source) || current.Generation == nil ||
		*current.Generation != *q.Generation {
		return identity{}, "expired"
	}
	return current, ""
}

// Ответы не содержат транспорта, реквизитов и неконтролируемого тела ошибки.
// Пустой и ошибочный ответ нельзя принять за корректный пустой массив.
func readJSON(ctx context.Context, port int, path string, opts transport.Options, dst any) string {
	body, failure := transport.Exchange(ctx, port, "GET", path, nil, opts)
	if failure != "" {
		return failure
	}
	if json.Unmarshal(body, dst) != nil {
		return "invalid"
	}
	return ""
}

// Поток событий общий с чатами. Даже без событий по таймауту проверяем
// каталог заново, чтобы восстановить пропущенные изменения при обрыве связи.
func watch(ctx context.Context, port int) Page {
	wait, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	stream := events.Shared.Subscribe(wait, port, "trackers-changed")
	select {
	case <-wait.Done():
		return Page{}
	case _, ok := <-stream:
		if !ok {
			return Page{Error: "offline"}
		}
		return Page{Changed: true}
	}
}

func (q Query) analysisPath() string {
	return "/api/analysis/" + q.ID + "?source=" + url.QueryEscape(q.Source)
}
