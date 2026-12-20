package sandboxes

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/netip"
	"regexp"
	"strconv"
	"strings"

	"grigdesk.local/tools/client/core/platform/api"
)

const endpoint = "/api/sandboxes"

var (
	taskID = regexp.MustCompile(`^[1-9][0-9]{0,18}$`)
	nameID = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,40}$`)
	domain = regexp.MustCompile(`^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$`)
)

type profile struct {
	ID        string `json:"id"`
	Raise     bool   `json:"canRaise"`
	Dismantle *bool  `json:"canDismantle"`
	Reason    string `json:"reason"`
}

type folder struct {
	Name   string `json:"name"`
	Path   string `json:"path"`
	Branch string `json:"branch"`
}

type argument struct {
	Key      string `json:"key"`
	Label    string `json:"label"`
	Type     string `json:"type"`
	Required *bool  `json:"required"`
	Hint     string `json:"hint"`
}

type action struct {
	ID          string     `json:"id"`
	Label       string     `json:"label"`
	Description string     `json:"description"`
	Args        []argument `json:"args"`
	Confirm     string     `json:"confirm"`
}

type entry struct {
	Stand
	Owner       string   `json:"owner"`
	Slot        *int     `json:"slot"`
	FePort      *int     `json:"fePort"`
	APIPort     *int     `json:"apiPort"`
	ServiceHost string   `json:"serviceHost"`
	Repos       []folder `json:"repos"`
	StandAlive  *bool    `json:"standAlive"`
	FeAlive     *bool    `json:"feAlive"`
	Binding     string   `json:"profileBinding"`
	Removable   *bool    `json:"removable"`
	Reason      string   `json:"removableReason"`
	UpdatedAt   string   `json:"updatedAt"`
	Actions     []action `json:"actions"`
	Site        string   `json:"site,omitempty"`
	API         string   `json:"api,omitempty"`
	Revision    string   `json:"revision,omitempty"`
}

type job struct {
	Stand
	Action      string `json:"action"`
	ActionID    string `json:"actionId"`
	ActionLabel string `json:"actionLabel"`
	State       string `json:"state"`
	Index       int    `json:"index"`
	Total       int    `json:"total"`
	Label       string `json:"label"`
	Message     string `json:"message"`
	StartedAt   string `json:"startedAt"`
	FinishedAt  string `json:"finishedAt"`
}

type overview struct {
	Profiles []profile `json:"profiles"`
	Entries  []entry   `json:"sandboxes"`
	Jobs     []job     `json:"jobs"`
	Range    struct {
		From int `json:"from"`
		To   int `json:"to"`
	} `json:"manualRange"`
}

// Как в shared/plugins/sandboxes/serviceHost.ts, хост не может задавать путь,
// порт или схему. Для локального подключения запасной адрес всегда loopback.
func serviceHost(raw string) string {
	host := strings.ToLower(strings.TrimSpace(raw))
	if domain.MatchString(host) {
		return host
	}
	if strings.HasPrefix(host, "[") && strings.HasSuffix(host, "]") {
		addr, err := netip.ParseAddr(host[1 : len(host)-1])
		if err == nil && addr.Is6() && addr.Zone() == "" {
			return "[" + addr.String() + "]"
		}
	}
	return "127.0.0.1"
}

func address(host string, port *int) string {
	if port == nil || *port < 1 || *port > 65535 {
		return ""
	}
	return "http://" + host + ":" + strconv.Itoa(*port)
}

func (s Stand) valid() bool {
	return taskID.MatchString(s.Task) && (s.Profile == "" || nameID.MatchString(s.Profile))
}

func (j job) valid() bool {
	return j.Stand.valid() && j.StartedAt != "" && j.Index >= 0 && j.Total >= 0 &&
		(j.Action == "up" || j.Action == "down" || j.Action == "run") &&
		(j.ActionID == "" || nameID.MatchString(j.ActionID)) &&
		(j.State == "running" || j.State == "done" || j.State == "failed")
}

// Повтор имён привёл бы к двум разным подписям у одного поля или действия.
// Схема формы проверяется до показа и повторно при подтверждении.
func declarationsValid(actions []action) bool {
	seen := map[string]bool{}
	for _, a := range actions {
		if !nameID.MatchString(a.ID) || seen[a.ID] || strings.TrimSpace(a.Label) == "" || a.Args == nil {
			return false
		}
		seen[a.ID] = true
		keys := map[string]bool{}
		for _, field := range a.Args {
			if !nameID.MatchString(field.Key) || keys[field.Key] || field.Required == nil ||
				(field.Type != "number" && field.Type != "text") {
				return false
			}
			keys[field.Key] = true
		}
	}
	return true
}

// Отпечаток связывает подтверждение с конкретной записью, последним заданием и манифестом.
// Проверка порта может измениться прямо в диалоге и сама по себе не меняет адресата.
func (e *entry) prepare(previous string) bool {
	if !e.Stand.valid() || e.Repos == nil || e.Removable == nil || !declarationsValid(e.Actions) ||
		(e.Owner != "manual" && e.Owner != "pipeline") ||
		(e.Binding != "" && e.Binding != "verified" && e.Binding != "inferred") {
		return false
	}
	switch e.Reason {
	case "", "pipeline_owned", "job_running", "unknown_owner":
	default:
		return false
	}
	e.ServiceHost = serviceHost(e.ServiceHost)
	e.Site = address(e.ServiceHost, e.FePort)
	e.API = address(e.ServiceHost, e.APIPort)
	if e.Site == "" {
		e.FeAlive = nil
	}
	if e.Actions == nil {
		e.Actions = []action{}
	}

	identity := *e
	identity.FeAlive = nil
	identity.StandAlive = nil
	identity.Revision = previous
	data, _ := json.Marshal(identity)
	digest := sha256.Sum256(data)
	e.Revision = hex.EncodeToString(digest[:])
	return true
}

// Журнал адресуется только по номеру, реестр — по паре из номера и профиля.
// Старые профили без canDismantle наследуют прежнее право canRaise.
func (o *overview) prepare() bool {
	if o.Profiles == nil || o.Entries == nil || o.Jobs == nil ||
		o.Range.From <= 0 || o.Range.To < o.Range.From {
		return false
	}
	profiles := map[string]bool{}
	for i := range o.Profiles {
		p := &o.Profiles[i]
		if !nameID.MatchString(p.ID) || profiles[p.ID] {
			return false
		}
		profiles[p.ID] = true
		if p.Dismantle == nil {
			p.Dismantle = &p.Raise
		}
	}

	starts := map[string]string{}
	for _, j := range o.Jobs {
		if !j.valid() || starts[j.Task] != "" {
			return false
		}
		starts[j.Task] = j.StartedAt
	}
	stands := map[Stand]bool{}
	for i := range o.Entries {
		e := &o.Entries[i]
		if stands[e.Stand] || !e.prepare(starts[e.Task]) {
			return false
		}
		stands[e.Stand] = true
	}
	return true
}

// Пример проходит ту же проверку и проекцию, что и ответ сессионного API.
// Ошибку чтения нельзя выдавать за отсутствие стендов у пользователя.
func readOverview(ctx context.Context, port int) (*overview, string) {
	var data overview
	if failure := api.Read(ctx, port, endpoint, demo, &data); failure != "" {
		return nil, failure
	}
	if !data.prepare() {
		return nil, "invalid"
	}
	return &data, ""
}
