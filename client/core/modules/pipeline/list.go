package pipeline

import (
	"encoding/json"
	"strings"
)

type Stage struct {
	Status string `json:"status"`
	At     string `json:"at,omitempty"`
}

// ArbiterRetry показывает границу автоматического повтора в миллисекундах Unix.
// Ручной разбор этой отсрочкой не ограничен.
type ArbiterRetry struct {
	Reason      string `json:"reason"`
	Until       int64  `json:"until"`
	CanRetryNow bool   `json:"canRetryNow,omitempty"`
}

type Stall struct {
	ArbiterRetry *ArbiterRetry `json:"arbiterRetry,omitempty"`
	Outcome      string        `json:"outcome,omitempty"`
	Owner        string        `json:"owner,omitempty"`
	Stage        string        `json:"stage"`
	Node         string        `json:"node"`
	Title        string        `json:"title"`
	Hint         string        `json:"hint"`
	Detail       string        `json:"detail"`
	Comment      string        `json:"comment"`
	Since        string        `json:"since"`
	Phase        string        `json:"phase"`
	Arbitrable   bool          `json:"arbitrable"`
	Conversation *History      `json:"conversation,omitempty"`
}

type summary struct {
	Task          json.Number
	Source        string
	Title         string
	Profile       string
	Route         string
	Attempt       string
	ReadOnly      bool
	DaemonAlive   bool
	Held          bool
	HoldPending   bool
	StalledHuman  bool
	ManualStop    string
	Result        string
	Stages        []string
	StageMap      map[string]Stage
	UpdatedAt     float64
	Stall         *Stall
	Arbitrating   *struct{ Actor string }
	BootstrapStop *struct{ State string }
	Silence       *struct {
		Stage string
		Sec   int
	}
}

// Activity передаёт доске только состояние открытой попытки.
// Название тикета, профиль и история шагов остаются в очереди конвейера.
type Activity struct {
	Group  string `json:"group"`
	State  string `json:"state"`
	Stage  string `json:"stage"`
	Silent bool   `json:"silent"`
}

type Row struct {
	Activity
	ID          string   `json:"id"`
	Profile     string   `json:"profile"`
	Title       string   `json:"title"`
	Route       string   `json:"route"`
	Attempt     string   `json:"attempt"`
	ReadOnly    bool     `json:"readOnly"`
	Updated     float64  `json:"updated"`
	Steps       []string `json:"steps"`
	Since       string   `json:"since"`
	Live        bool     `json:"live"`
	Arbitrating bool     `json:"arbitrating"`
	Manual      string   `json:"manual"`
	Held        bool     `json:"held"`
	Preparing   bool     `json:"preparing"`
	Terminal    bool     `json:"terminal"`
}

func (q Query) readsQueue() bool {
	return q.Kind == "list" || q.Kind == "counts" || q.Kind == "activity"
}

// Даже у пустой очереди есть подтверждённые нули. При ошибке чтения
// возвращаем страницу без счётчиков, чтобы отличить её от пустой.
func (q Query) queuePage(size int) Page {
	page := Page{Counts: map[string]int{
		"running":  0,
		"waiting":  0,
		"stopped":  0,
		"finished": 0,
	}}

	switch q.Kind {
	case "list":
		page.Rows = make([]Row, 0, size)
	case "activity":
		page.Activity = make(map[string]Activity)
	}

	return page
}

// В общей шапке учитываем и завершённые попытки, и задачи без трекера.
// Ограничение по подтверждённому источнику относится только к доске.
func (p *Page) include(row Row, source string) {
	p.Counts[row.Group]++

	if p.Rows != nil {
		p.Rows = append(p.Rows, row)
	} else if p.Activity != nil && source != "" && row.Group != "finished" {
		p.Activity[source+":"+row.ID] = row.Activity
	}
}

// Источник подтверждает сервер только при явном запросе. Старая версия
// без подтверждения не даёт оснований связывать попытку по одному номеру.
func (c connection) list() Page {
	bySource := c.Kind == "activity"
	path := "/api/tasks"

	if bySource {
		path += "?sources=1"
	}

	var data struct {
		Tasks          []summary
		SilenceWindow  int
		SourcesVersion int
	}

	if failure := c.get(path, &data); failure != "" {
		return Page{Error: failure}
	}
	if data.Tasks == nil || bySource && data.SourcesVersion != 1 {
		return Page{Error: "invalid"}
	}

	page := c.queuePage(len(data.Tasks))
	seen := make(map[string]bool)

	for _, task := range data.Tasks {
		row := task.row(data.SilenceWindow)

		if !numberPattern.MatchString(row.ID) || seen[row.ID] {
			return Page{Error: "invalid"}
		}
		seen[row.ID] = true

		page.include(row, task.Source)
	}

	return page
}

// В result могут сохраняться отметки возврата на этап и восстановления.
// Для открытой попытки состояние определяют признаки запуска, ожидания и остановки.
func (s summary) row(window int) Row {
	row := Row{
		ID:          s.Task.String(),
		Profile:     s.Profile,
		Route:       s.Route,
		Title:       s.Title,
		Attempt:     s.Attempt,
		Updated:     s.UpdatedAt,
		ReadOnly:    s.ReadOnly,
		Live:        s.DaemonAlive,
		Manual:      s.ManualStop,
		Held:        s.Held,
		Preparing:   s.HoldPending,
		Terminal:    closedAttempt(s.Result),
		Arbitrating: s.Arbitrating != nil,
	}
	var waiting, running, failed string
	for _, key := range s.Stages {
		status := s.StageMap[key].Status
		row.Steps = append(row.Steps, status)
		switch status {
		case "wait", "waiting", "premature":
			if strings.HasPrefix(key, "GATE_") {
				waiting = key
			}
		case "fail", "failed", "stall":
			failed = key
		case "run", "running":
			running = key
		}
	}

	row.Stage = running
	if s.Silence != nil && row.Live {
		row.Stage = s.Silence.Stage
		row.Silent = window > 0 && s.Silence.Sec >= window
	}
	if !row.Live && failed != "" {
		row.Stage = failed
	}
	if waiting != "" && !row.Live {
		row.Stage = waiting
	}
	if s.Stall != nil && s.Stall.Stage != "" {
		row.Stage = s.Stall.Stage
	}
	row.Since = s.StageMap[row.Stage].At
	if s.Stall != nil && s.Stall.Since != "" {
		row.Since = s.Stall.Since
	}

	row.Group, row.State = s.state(row, waiting)
	return row
}

// Закрытая попытка, ручная остановка и подготовка имеют приоритет
// над оставшимся в реестре running или waiting от предыдущего захода.
func (s summary) state(row Row, gate string) (string, string) {
	switch {
	case row.Terminal:
		return "finished", s.Result
	case row.ReadOnly:
		return "finished", "archived"
	case row.Preparing:
		return "running", "preparing"
	case row.Held:
		return "waiting", "held"
	case row.Manual == "stopping":
		return "running", "stopping"
	case row.Manual == "unconfirmed":
		// Исход команды ещё неизвестен. Пока процесс жив,
		// попытка должна оставаться доступна в группе работающих.
		if row.Live {
			return "running", "unconfirmed"
		}

		return "stopped", "unconfirmed"
	case row.Manual != "":
		return "stopped", "stopped"
	case row.Arbitrating:
		return "running", "analysis"
	case s.BootstrapStop != nil && s.BootstrapStop.State == "waiting":
		return "waiting", "question"
	case s.BootstrapStop != nil && s.BootstrapStop.State == "answered" && !row.Live:
		return "waiting", "answered"
	case s.Stall != nil && s.Stall.Phase != "bootstrap":
		return "stopped", "stopped"
	case row.Live:
		return "running", "running"
	case gate != "" || s.StalledHuman:
		return "waiting", "waiting"
	default:
		return "stopped", "paused"
	}
}
