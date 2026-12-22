package pipeline

import "strings"

// В старом реестре граф доступен без доверенной попытки. В новом
// сверяем голову с обеих сторон чтения, иначе не показываем кнопок записи.
func (c connection) card() Page {
	var before head
	var blocked string
	if c.addressable() {
		before, blocked = c.current()
	}

	card, failure := c.graph()
	if failure != "" {
		return Page{Error: failure}
	}
	if card.ReadOnly {
		return Page{Card: card}
	}
	if !c.addressable() || blocked == "expired" {
		return Page{Error: "expired"}
	}
	if blocked != "" {
		card.Blocked = blocked
		return Page{Card: card}
	}

	c.Revision = before.revision(c.Task)
	if _, failure = c.verify(); failure != "" {
		return Page{Error: failure}
	}
	card.bind(c.Task, before)
	return Page{Card: card}
}

// Профиль проверяется даже для архивного графа. Задачи с
// обязательной очисткой остаются доступны только для просмотра.
func (c connection) graph() (*Card, string) {
	var data graph
	if failure := c.get(c.path()+"/graph", &data); failure != "" {
		return nil, failure
	}
	if data.Task.String() != c.Task || data.Profile != c.Profile {
		return nil, "expired"
	}
	card := data.project(c.port)
	if card == nil {
		return nil, "invalid"
	}
	if data.CleanupAction != nil {
		card.Blocked = "pipeCleanup"
	}
	return card, ""
}

// Возвращаем ссылку именно на этап текущего снимка. Отсутствие
// ключа запрещает использовать соседний узел в качестве цели.
func (p *Card) find(id string) *Node {
	for index := range p.Nodes {
		if p.Nodes[index].ID == id {
			return &p.Nodes[index]
		}
	}
	return nil
}

// Текущая остановка может указывать виновника, когда сам курсор
// уже дошёл до служебного узла. На воротах приоритет у точного курсора.
func (p *Card) bind(task string, h head) {
	p.Revision = h.revision(task)
	p.Terminal = h.Terminal
	if h.Mobile == nil {
		for index := range p.Nodes {
			p.Nodes[index].Rewind = false
		}
	}
	if h.Terminal != "" || p.ReadOnly || p.Preparing || p.Blocked != "" {
		return
	}

	if p.Live != h.Running {
		p.Blocked = "expired"
		return
	}
	if h.Prelude != nil && h.Prelude.Bootstrap != nil && h.Prelude.Bootstrap.State == "waiting" {
		for _, node := range p.Nodes {
			if node.Scope == "bootstrap" && node.Document == "recon" {
				p.Current = node.ID
				p.Command = "answer"
				return
			}
		}
		p.Blocked = "expired"
		return
	}
	if h.Running {
		p.Command = "stop"
		return
	}
	if m := h.Mobile; m != nil && m.Node != nil && p.Stall == nil {
		if node := p.find(*m.Node); node != nil {
			p.Current = node.ID
			if node.Kind == "human" && strings.HasPrefix(node.ID, "gate_") {
				if (m.State == "paused" || m.State == "ready") && node.Status == "wait" &&
					node.Key == strings.ToUpper(node.ID) && keyPattern.MatchString(node.Key) {
					p.Command = "gate"
				} else {
					p.Blocked = "pipeGateMoved"
				}
				return
			}
		}
	}
	if p.Stall != nil && p.Stall.Arbitrable && h.Mobile != nil && h.Mobile.State == "stopped" {
		p.Command = "arbiter"
		return
	}
	p.Command = "resume"
}

// Привязка документа к назначению узла такая же, как у карточки в браузере.
// Неизвестный агент может отдать вердикт без отдельного файла.
func documentFor(id string) string {
	switch id {
	case "gate_plan", "plan", "skeptic", "validate", "translator", "perfplan", "perfskeptic":
		return "plan"
	case "gate_cause", "diagnose", "hyposkeptic", "proof", "hunt_access", "hunt_data", "hunt_errors",
		"hunt_race", "verify", "baseline":
		return "diag"
	case "gate_accept", "browser", "triage", "measure", "measurecheck":
		return "report"
	case "scout":
		return "recon"
	case "ship", "review", "audit":
		return id
	default:
		return ""
	}
}
