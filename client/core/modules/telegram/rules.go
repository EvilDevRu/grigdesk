package telegram

import (
	"context"
	"encoding/json"
	"regexp"
	"slices"
	"strings"

	"grigdesk.local/tools/client/core/platform/api"
)

type Tracker struct {
	GroupID       *int64 `json:"groupId"`
	ResponsibleID *int64 `json:"responsibleId"`
	Priority      int    `json:"priority"`
}

type Automatic struct {
	Enabled    bool    `json:"enabled"`
	Confidence float64 `json:"minConfidence"`
	Max        int     `json:"maxPerDay"`
}

type Address struct {
	Project  string  `json:"project"`
	ChatID   *int64  `json:"chatId"`
	Username *string `json:"username"`
	ThreadID *int64  `json:"threadId"`
}

type Rule struct {
	Address
	Title    string    `json:"title"`
	Kind     string    `json:"kind"`
	Tracker  Tracker   `json:"b24"`
	AutoTask Automatic `json:"autoTask"`
	Notify   bool      `json:"notifyTaskCreated"`
	Agent    bool      `json:"agentSearch"`
}

type Policy struct {
	Projects    []string `json:"projects"`
	Rules       []Rule   `json:"rules"`
	Fingerprint string   `json:"policyFingerprint"`
	originals   []map[string]json.RawMessage
}

var username = regexp.MustCompile("^[A-Za-z][A-Za-z0-9_]{4,31}$")

func validID(value *int64) bool {
	return value == nil || *value > 0 && *value <= maxID
}

// Снимок хранит исходные поля только внутри Go. В форму выдаём известные
// свойства, а при записи переносим и настройки, которых редактор не меняет.
func readPolicy(ctx context.Context, port int) (*Policy, string) {
	var raw struct {
		Rules             []json.RawMessage
		Projects          []string
		PolicyFingerprint string
	}
	if failure := api.Read(ctx, port, prefix+"rules", example.Rules, &raw); failure != "" {
		return nil, failure
	}
	if !fingerprint.MatchString(raw.PolicyFingerprint) || raw.Rules == nil || raw.Projects == nil {
		return nil, "invalid"
	}
	p := &Policy{
		Projects:    raw.Projects,
		Fingerprint: raw.PolicyFingerprint,
		Rules:       []Rule{},
	}
	for _, data := range raw.Rules {
		var row Rule
		var original map[string]json.RawMessage
		if json.Unmarshal(data, &row) != nil || json.Unmarshal(data, &original) != nil ||
			row.Project == "" || row.ChatID == nil && row.Username == nil ||
			!validID(row.ThreadID) || row.Kind != "bug" && row.Kind != "wish" {
			return nil, "invalid"
		}
		p.Rules = append(p.Rules, row)
		p.originals = append(p.originals, original)
	}
	return p, ""
}

func validRule(r Rule) bool {
	return r.Project != "" && (r.Kind == "bug" || r.Kind == "wish") &&
		r.Tracker.Priority >= 0 && r.Tracker.Priority <= 2 && validID(r.Tracker.GroupID) &&
		validID(r.Tracker.ResponsibleID) && r.AutoTask.Confidence >= 0 && r.AutoTask.Confidence <= 1 &&
		r.AutoTask.Max >= 0 && r.AutoTask.Max <= 100
}

// Существующая строка меняет только параметры обработки. Номер и имя чата
// для неё восстанавливаем из свежего снимка, включая правила по одному имени.
func (p *Policy) apply(index int, r Rule) bool {
	if !validRule(r) {
		return false
	}
	if index < 0 || r.Project != p.Rules[index].Project {
		if !slices.Contains(p.Projects, r.Project) {
			return false
		}
	}
	if index < 0 {
		if !validID(r.ThreadID) || r.ChatID == nil && r.Username == nil ||
			r.ChatID != nil && (*r.ChatID == 0 || *r.ChatID < -maxID || *r.ChatID > maxID) ||
			r.Username != nil && !username.MatchString(*r.Username) {
			return false
		}
		r.Title = strings.TrimSpace(r.Title)
		p.originals = append(p.originals, map[string]json.RawMessage{})
		index = len(p.originals) - 1
	} else {
		old := p.Rules[index]
		r.ChatID, r.Username, r.ThreadID, r.Title = old.ChatID, old.Username, old.ThreadID, old.Title
	}
	data, err := json.Marshal(r)
	return err == nil && json.Unmarshal(data, &p.originals[index]) == nil
}

// Номер строки имеет смысл только при совпадении всей версии и владельца.
// Изменение доступа агентов никогда не уезжает в общей записи allowlist.
func edit(ctx context.Context, port int, q Query) Page {
	if port == 0 || q.BotID <= 0 || q.Index == nil || !fingerprint.MatchString(q.Fingerprint) {
		return Page{Error: "invalid"}
	}
	p, failure := readPolicy(ctx, port)
	if failure != "" {
		return Page{Error: failure}
	}
	index := *q.Index
	if p.Fingerprint != q.Fingerprint || index >= len(p.Rules) || index < -1 {
		return Page{Error: "tgChanged"}
	}
	switch q.Kind {
	case "agent":
		if index < 0 || q.Enabled == nil {
			return Page{Error: "invalid"}
		}
		return send(ctx, port, "PUT", "rules/agent-search", map[string]any{
			"botId":                     q.BotID,
			"enabled":                   *q.Enabled,
			"expectedPolicyFingerprint": p.Fingerprint,
			"rule":                      p.Rules[index].Address,
		})
	case "save":
		if q.Rule == nil || !p.apply(index, *q.Rule) {
			return Page{Error: "tgInvalidRule"}
		}
	case "remove":
		if index < 0 {
			return Page{Error: "invalid"}
		}
		p.originals = slices.Delete(p.originals, index, index+1)
	}
	for _, row := range p.originals {
		delete(row, "agentSearch")
	}
	return send(ctx, port, "PUT", "rules", map[string]any{
		"botId":             q.BotID,
		"policyFingerprint": p.Fingerprint,
		"rules":             p.originals,
	})
}
