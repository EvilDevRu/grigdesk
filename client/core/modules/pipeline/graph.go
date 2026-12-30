package pipeline

import (
	"bytes"
	"encoding/json"
	"errors"
	"net"
	"regexp"
	"strconv"
	"strings"

	"grigdesk.local/tools/client/core/platform/transport"
)

type origin struct {
	Scope      string
	OriginID   string
	Executable bool
}

type position struct {
	id    string
	point [2]float64
}

type positions []position

// Порядок свойств pos совпадает с порядком этапов опубликованной машины.
// Координаты храним отдельно для развёрнутой схемы с ручной раскладкой.
func (p *positions) UnmarshalJSON(raw []byte) error {
	decoder := json.NewDecoder(bytes.NewReader(raw))
	start, err := decoder.Token()
	if err != nil || start != json.Delim('{') {
		return errors.New("ожидались позиции этапов")
	}

	seen := map[string]bool{}
	for decoder.More() {
		key, err := decoder.Token()
		id, ok := key.(string)
		var xy []float64
		if err != nil || !ok || id == "" || seen[id] || decoder.Decode(&xy) != nil || len(xy) != 2 {
			return errors.New("некорректная позиция этапа")
		}
		seen[id] = true
		*p = append(*p, position{
			id:    id,
			point: [2]float64{xy[0], xy[1]},
		})
	}
	_, err = decoder.Token()
	return err
}

type graph struct {
	Task                 json.Number
	Profile              string
	Route                string
	ReadOnly             *bool
	WorkspaceMode        string
	Sandbox              *struct{}
	Pos                  positions
	Nodes                map[string][]json.RawMessage
	NodeOrigins          map[string]origin
	NodeMeta             map[string]Metadata
	Edges                [][]string
	Statuses             map[string]string
	Keys                 map[string]string
	RunnerKeys           map[string]string
	Loops                map[string]int
	Loop                 *Loop
	LoopProgress         *LoopProgress
	DaemonAlive          bool
	Progress             struct{ Current string }
	Held                 bool
	HoldPending          bool
	CleanupAction        *struct{}
	Stall                *Stall
	Timing               *Timing
	FePort               json.Number
	ServiceHost          string
	ArbiterConversations []History
	ArbiterLog           []Record
	ArbiterGate          *struct {
		PublicationPending bool
		Started            bool
		ArbiterRetry       *ArbiterRetry
	}
}

type Timing struct {
	WorkSec        int64    `json:"workSec"`
	GateWaitSec    int64    `json:"gateWaitSec"`
	Approximate    bool     `json:"approximate"`
	RunningSinceMs *float64 `json:"runningSinceMs"`
}

type Loop struct {
	Lead   string `json:"lead"`
	Worker string `json:"worker"`
}

type LoopProgress struct {
	Round     *int `json:"round"`
	Stage     *int `json:"stage"`
	MaxRounds *int `json:"maxRounds"`
}

type Node struct {
	ID       string     `json:"id"`
	Key      string     `json:"key"`
	Kind     string     `json:"kind"`
	Label    string     `json:"label"`
	Scope    string     `json:"scope"`
	Status   string     `json:"status"`
	Document string     `json:"document"`
	Point    [2]float64 `json:"point"`
	Rewind   bool       `json:"rewind"`
	Stage    string     `json:"stage,omitempty"`
	Metadata
}

type Edge struct {
	From   string `json:"from"`
	To     string `json:"to"`
	Label  string `json:"label"`
	Back   bool   `json:"back"`
	Count  int    `json:"count"`
	Layout string `json:"layout"`
}

type Card struct {
	Nodes              []Node        `json:"nodes"`
	Edges              []Edge        `json:"edges"`
	Current            string        `json:"current"`
	Route              string        `json:"route"`
	Timing             *Timing       `json:"timing"`
	Loop               *Loop         `json:"loop"`
	Progress           *LoopProgress `json:"progress"`
	Stall              *Stall        `json:"stall"`
	GateRetry          *ArbiterRetry `json:"gateRetry,omitempty"`
	PublicationPending bool          `json:"publicationPending,omitempty"`
	Stand              string        `json:"stand"`
	Closure            *Closure      `json:"closure,omitempty"`
	History            []History     `json:"history"`
	Records            []Record      `json:"records"`
	ReadOnly           bool          `json:"readOnly"`
	Blocked            string        `json:"blocked"`
	Revision           string        `json:"revision"`
	Command            string        `json:"command"`
	Live               bool          `json:"live"`
	Terminal           string        `json:"terminal"`
	Held               bool          `json:"held"`
	Preparing          bool          `json:"preparing"`
}

var hostName = regexp.MustCompile(`(?i)^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$`)

func (g graph) validStandPort() bool {
	number, err := strconv.ParseUint(g.FePort.String(), 10, 16)
	return err == nil && number > 0
}

// Схему и путь задаёт клиент. Если у профиля нет своего хоста, на
// телефоне используем адрес выбранного компьютера без порта управления.
func (g graph) stand(port int) string {
	if port == 0 || !g.validStandPort() {
		return ""
	}

	host := strings.TrimSpace(g.ServiceHost)
	if host == "" {
		host = transport.Host(port)
	}
	if strings.HasPrefix(host, "[") && strings.HasSuffix(host, "]") {
		host = host[1 : len(host)-1]
		if net.ParseIP(host) == nil {
			return ""
		}
	} else if !hostName.MatchString(host) || strings.Contains(host, "..") {
		return ""
	}
	return "http://" + net.JoinHostPort(host, g.FePort.String()) + "/"
}

// Кортежи читаются только в опубликованном графе. Неизвестный тип
// остаётся видимым, но служебному узлу не даём команду возврата.
func (g graph) node(pos position) (Node, bool) {
	id := pos.id
	tuple := g.Nodes[id]
	source := g.NodeOrigins[id]
	node := Node{
		ID:       id,
		Point:    pos.point,
		Key:      g.Keys[id],
		Scope:    source.Scope,
		Status:   g.Statuses[id],
		Metadata: g.NodeMeta[id],
	}
	if len(tuple) == 0 || json.Unmarshal(tuple[0], &node.Kind) != nil {
		return Node{}, false
	}
	if len(tuple) > 1 {
		if json.Unmarshal(tuple[1], &node.Label) != nil {
			return Node{}, false
		}
	}
	if node.Label == "" {
		node.Label = id
	}
	if !g.DaemonAlive && node.Status == "run" {
		node.Status = "paused"
	}
	if node.Status == "" {
		node.Status = "pending"
	}
	node.Document = documentFor(id)
	if source.Scope == "bootstrap" && source.OriginID == "scout" {
		node.Document = "recon"
	}
	// У составного шага ключ политики исполнителя может отличаться
	// от ключа перехода. Синтетическим узлам редактор недоступен.
	if node.Kind == "agent" && source.Executable && (source.Scope == "route" ||
		source.Scope == "bootstrap") && source.OriginID == id && len(id) <= 41 && symbolPattern.MatchString(id) {
		stage := g.RunnerKeys[id]
		if node.Runner != nil && node.Runner.Stage != "" {
			stage = node.Runner.Stage
		}
		if stage == "" {
			stage = node.Key
		}
		if keyPattern.MatchString(stage) {
			node.Stage = stage
		}
	}

	node.Rewind = source.Executable && source.Scope == "route" && source.OriginID == id &&
		(node.Kind == "agent" || node.Kind == "code") && keyPattern.MatchString(node.Key) &&
		(node.Status == "done" || node.Status == "fail" || node.Status == "stall")
	return node, true
}

// Схема может содержать переходы к скрытым служебным узлам.
// Не замыкаем такие пробелы выдуманным переходом к следующему этапу.
func (g graph) project(port int) *Card {
	if len(g.Pos) == 0 || g.Edges == nil || g.Nodes == nil {
		return nil
	}
	card := &Card{
		Route:     g.Route,
		Current:   g.Progress.Current,
		Loop:      g.Loop,
		Progress:  g.LoopProgress,
		Timing:    g.Timing,
		Stall:     g.Stall,
		Live:      g.DaemonAlive,
		Held:      g.Held,
		Preparing: g.HoldPending,
		ReadOnly:  g.ReadOnly == nil || *g.ReadOnly,
		History:   g.ArbiterConversations,
		Records:   g.ArbiterLog,
		Stand:     g.stand(port),
		Closure:   g.closure(),
		Edges:     []Edge{},
	}
	if g.ArbiterGate != nil && !g.ArbiterGate.Started && g.Stall == nil {
		card.GateRetry = g.ArbiterGate.ArbiterRetry
	}
	card.PublicationPending = g.ArbiterGate != nil && g.ArbiterGate.Started &&
		g.ArbiterGate.PublicationPending && g.Stall == nil && !g.DaemonAlive
	nodes := map[string]bool{}
	for _, pos := range g.Pos {
		node, ok := g.node(pos)
		if !ok {
			return nil
		}
		nodes[node.ID] = true
		card.Nodes = append(card.Nodes, node)
	}
	if g.Stall != nil && nodes[g.Stall.Node] {
		card.Current = g.Stall.Node
	}
	if !nodes[card.Current] {
		card.Current = card.Nodes[0].ID
		for _, node := range card.Nodes {
			// До первого этапа progress.current пуст, хотя уже строится стенд.
			// У остановленного процесса node() заменяет run на paused.
			if node.Status == "run" && card.Stall == nil && !card.ReadOnly {
				card.Current = node.ID
				break
			}
			if node.Status == "done" && node.ID != "sandbox" {
				card.Current = node.ID
			}
		}
	}

	for _, tuple := range g.Edges {
		if len(tuple) < 4 || !nodes[tuple[0]] || !nodes[tuple[1]] {
			continue
		}
		edge := Edge{
			From:  tuple[0],
			To:    tuple[1],
			Label: tuple[2],
			Back:  tuple[3] == "fail",
		}
		if len(tuple) > 4 {
			edge.Layout = tuple[4]
		}
		if edge.Back {
			edge.Count = g.Loops[edge.From]
		}
		card.Edges = append(card.Edges, edge)
	}
	return card
}
