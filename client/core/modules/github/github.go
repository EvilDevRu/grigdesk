// Package github связывает состояние одного репозитория с приёмом Issues.
// Подключением и вводом токена по-прежнему управляет окно настроек.
package github

import (
	"context"
	"encoding/json"
	"regexp"
	"strings"

	"grigdesk.local/tools/client/core/incoming"
	"grigdesk.local/tools/client/core/platform/api"
	"grigdesk.local/tools/client/core/platform/transport"
)

type Query struct {
	Kind                      string
	RepositoryID              string
	ExpectedPolicyFingerprint string
	Project                   string
	TaskKind                  string
	ActivationVersion         *int64
}

type Status struct {
	Configured     *bool  `json:"configured"`
	RepositoryID   string `json:"repositoryId"`
	FullName       string `json:"fullName"`
	Connection     string `json:"connection"`
	Reason         string `json:"reason,omitempty"`
	CleanupPending bool   `json:"cleanupPending"`
}

type Page struct {
	Status      *Status           `json:"status,omitempty"`
	Channel     *incoming.Channel `json:"channel,omitempty"`
	Project     string            `json:"project,omitempty"`
	TaskKind    string            `json:"taskKind,omitempty"`
	Automatic   bool              `json:"automatic,omitempty"`
	Fingerprint string            `json:"fingerprint,omitempty"`
	RulesError  string            `json:"rulesError,omitempty"`
	Error       string            `json:"error,omitempty"`
}

type rule struct {
	RepositoryID string          `json:"repositoryId"`
	Project      string          `json:"project"`
	Kind         string          `json:"kind"`
	Board        json.RawMessage `json:"b24,omitempty"`
	AutoTask     *struct {
		Enabled       bool    `json:"enabled"`
		MinConfidence float64 `json:"minConfidence"`
		MaxPerDay     int     `json:"maxPerDay"`
	} `json:"autoTask,omitempty"`
}

const statusPath = "/api/github/status"
const rulesPath = "/api/github/rules"
const sampleStatus = `{"configured":true,"connection":"connected","repositoryId":"12","fullName":"shop/web"}`

var fingerprint = regexp.MustCompile("^ghpol1:[0-9a-f]{64}$")
var repository = regexp.MustCompile("^[1-9][0-9]*$")
var sampleRules = []byte(`{"rules":[{"repositoryId":"12","project":"mayak-web","kind":"bug"}],
	"policyFingerprint":"ghpol1:` + strings.Repeat("a", 64) + `"}`)

// Параметры, которых нет в форме, берём только из свежего серверного правила.
// Право на поиск агентами управляется отдельно и в PUT не передаётся.
func readRule(ctx context.Context, port int, id string) (rule, string, string) {
	var policy struct {
		Rules             []rule
		PolicyFingerprint string
	}
	if failure := api.Read(ctx, port, rulesPath, sampleRules, &policy); failure != "" {
		return rule{}, "", failure
	}
	if !fingerprint.MatchString(policy.PolicyFingerprint) || policy.Rules == nil || len(policy.Rules) > 1 {
		return rule{}, "", "invalid"
	}
	if len(policy.Rules) == 0 {
		return rule{RepositoryID: id}, policy.PolicyFingerprint, ""
	}

	entry := policy.Rules[0]
	if entry.RepositoryID != id {
		return rule{}, "", "githubChanged"
	}
	if strings.TrimSpace(entry.Project) == "" || entry.Kind != "bug" && entry.Kind != "wish" {
		return rule{}, "", "invalid"
	}
	return entry, policy.PolicyFingerprint, ""
}

// Статус подключения остаётся доступен при отключённой очереди.
// Неполные данные подключённого репозитория запрещают изменение правила.
func readStatus(ctx context.Context, port int) (*Status, string) {
	var status Status
	if failure := api.Read(ctx, port, statusPath, []byte(sampleStatus), &status); failure != "" {
		return nil, failure
	}
	if status.Configured == nil {
		return nil, "invalid"
	}
	status.Reason = incoming.GitHubErrors()[status.Reason]

	switch status.Connection {
	case "connected":
		if !*status.Configured || !repository.MatchString(status.RepositoryID) ||
			status.FullName == "" || status.CleanupPending {
			return nil, "invalid"
		}
	case "disconnected", "degraded", "connecting", "disconnecting", "switching":
	default:
		return nil, "invalid"
	}

	return &status, ""
}

// Пока загружались правило и версия приёма, человек мог сменить
// репозиторий в настройках. Отбрасываем ответ прежнего подключения целиком.
func overview(ctx context.Context, port int) Page {
	status, failure := readStatus(ctx, port)
	if failure != "" || status.Connection != "connected" {
		return Page{Status: status, Error: failure}
	}

	channel := incoming.ReadChannel(ctx, port, "github")
	entry, version, rulesError := readRule(ctx, port, status.RepositoryID)
	current, failure := readStatus(ctx, port)
	if failure != "" {
		return Page{Error: failure}
	}
	if current.Connection != "connected" || current.RepositoryID != status.RepositoryID {
		return Page{Error: "githubChanged"}
	}
	if channel != nil {
		switch channel.Participation {
		case "active", "deactivated", "never_activated":
		default:
			channel = nil
		}
	}

	return Page{
		Status:      current,
		Channel:     channel,
		Project:     entry.Project,
		TaskKind:    entry.Kind,
		Automatic:   entry.AutoTask != nil && entry.AutoTask.Enabled,
		Fingerprint: version,
		RulesError:  rulesError,
	}
}

// Владелец и версия проверяются сервером при сохранении. Прежний сервер
// отклоняет расширенное тело, поэтому запись без версии не повторяем.
func save(ctx context.Context, port int, entry rule, expectedPolicyFingerprint string) string {
	data, err := json.Marshal(map[string]any{
		"repositoryId":              entry.RepositoryID,
		"expectedPolicyFingerprint": expectedPolicyFingerprint,
		"rules":                     []rule{entry},
	})
	if err != nil {
		return "invalid"
	}

	raw, failure := transport.Exchange(ctx, port, "PUT", rulesPath, data, transport.Options{
		MIME: "application/json",
		ErrorCodes: map[string]string{
			"github_account_changed":    "githubChanged",
			"github_not_connected":      "githubChanged",
			"github_rules_stale_policy": "githubChanged",
			"github_rules_invalid":      "githubInvalidRule",
			"invalid_request":           "githubRulesUpgrade",
			"tombstoned":                "githubProjectGone",
		},
	})
	if failure == "offline" || failure == "invalid" || failure == "oversized" {
		return "tgUncertain"
	}
	if failure != "" {
		return failure
	}

	var reply struct {
		OK    bool
		Rules []rule
	}
	if json.Unmarshal(raw, &reply) != nil || !reply.OK || len(reply.Rules) != 1 {
		return "tgUncertain"
	}
	got := reply.Rules[0]
	if got.RepositoryID != entry.RepositoryID || got.Project != entry.Project || got.Kind != entry.Kind {
		return "tgUncertain"
	}
	return ""
}

// Сохранение правила не активирует приём. Включение подтверждается
// отдельно для сохранённого правила, пауза доступна и при сбое его чтения.
func change(ctx context.Context, port int, q Query) string {
	if port == 0 || !repository.MatchString(q.RepositoryID) {
		return "invalid"
	}
	var entry rule
	if q.Kind != "deactivate" {
		current, version, failure := readRule(ctx, port, q.RepositoryID)
		if failure != "" {
			return failure
		}
		if q.ExpectedPolicyFingerprint != version || q.Kind == "activate" && current.Project == "" {
			return "githubChanged"
		}
		entry = current
	}

	status, failure := readStatus(ctx, port)
	if failure != "" {
		return failure
	}
	if status.Connection != "connected" || status.RepositoryID != q.RepositoryID {
		return "githubChanged"
	}
	if q.Kind == "save" {
		entry.Project = q.Project
		entry.Kind = q.TaskKind
		return save(ctx, port, entry, q.ExpectedPolicyFingerprint)
	}
	return incoming.Participate(ctx, port, "github", q.Kind, q.ActivationVersion)
}

// Демо использует тот же репозиторий, что и пример во «Входящих».
// Запись никогда не повторяется после неопределённого результата.
func Handle(ctx context.Context, port int, q Query) Page {
	switch q.Kind {
	case "list":
		return overview(ctx, port)
	case "save":
		if strings.TrimSpace(q.Project) == "" || len(q.Project) > 256 ||
			q.TaskKind != "bug" && q.TaskKind != "wish" {
			return Page{Error: "githubInvalidRule"}
		}
	case "activate", "deactivate":
		if q.ActivationVersion == nil || *q.ActivationVersion < 0 {
			return Page{Error: "invalid"}
		}
	default:
		return Page{Error: "invalid"}
	}

	return Page{Error: change(ctx, port, q)}
}
