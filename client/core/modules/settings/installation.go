package settings

import (
	"context"
	"encoding/json"
	"time"
)

type notice struct {
	Message string `json:"message"`
}

type preview struct {
	Provider  string     `json:"providerId"`
	Operation string     `json:"operation"`
	Token     string     `json:"token"`
	Expires   int64      `json:"expiresAt"`
	Command   string     `json:"command"`
	From      string     `json:"fromVersion"`
	Target    string     `json:"targetVersion"`
	Prefix    string     `json:"prefix"`
	Affected  []string   `json:"affectedProviderIds"`
	Warnings  []notice   `json:"warnings"`
	Holders   []struct{} `json:"holders"`
	Footprint []struct {
		Path   string `json:"path"`
		Action string `json:"action"`
	} `json:"footprint"`
	Shell []struct {
		File   string `json:"file"`
		Action string `json:"action"`
		Block  string `json:"block"`
	} `json:"shellChanges"`
}

type installWarnings struct {
	Models bool `json:"models"`
}

// Старые задания хранят строковые предупреждения, новые — записи с кодом.
// Передаём только известный признак, без журналов и текста сторонних программ.
func (warnings *installWarnings) UnmarshalJSON(data []byte) error {
	var entries []json.RawMessage
	if err := json.Unmarshal(data, &entries); err != nil {
		return err
	}

	for _, entry := range entries {
		var item struct{ Code string }
		if json.Unmarshal(entry, &item) == nil && item.Code == "models_refresh_failed" {
			warnings.Models = true
		}
	}
	return nil
}

type installJob struct {
	ID        string          `json:"id"`
	Provider  string          `json:"providerId"`
	Operation string          `json:"operation"`
	Status    string          `json:"status"`
	Stage     string          `json:"stage"`
	After     string          `json:"after"`
	Outcome   string          `json:"outcome"`
	Warnings  installWarnings `json:"warnings"`
	Terminal  *struct {
		Status string `json:"status"`
	} `json:"terminal,omitempty"`
}

type installStatus struct {
	Active *installJob           `json:"active"`
	Recent map[string]installJob `json:"recent"`
}

// Сопоставляем подтверждение запуска с запрошенной операцией. Быстрый
// сервер может вернуть её уже завершённой, без промежуточного состояния.
func (s installStatus) started(q Query) bool {
	job := s.Recent[q.ID]
	if s.Active != nil {
		job = *s.Active
		if job.Status != "running" {
			return false
		}
	} else if !oneOf("succeeded", "failed", "interrupted", "needs_attention")(job.Status) {
		return false
	}

	return job.ID != "" && job.Provider == q.ID && job.Operation == q.Target
}

// Запуск допускается только с одноразовой подготовкой выбранного исполнителя.
// Окно показывает команду и изменения оболочки, но никогда не запускает их само.
func install(ctx context.Context, port int, q Query) Reply {
	if q.ID == "" || !oneOf("install", "update", "reinstall", "uninstall")(q.Target) ||
		!oneOf("prepare", "start")(q.Action) {
		return failure("invalid")
	}
	path := "/api/providers/" + q.ID
	body := fields{}
	if q.Protocol == 2 {
		path = "/api/providers/installations/v2/" + q.ID
		if id := q.Input["installationId"]; q.Action == "prepare" && id != "" {
			if !pattern("^[0-9a-f]{64}$")(id) {
				return failure("invalid")
			}
			body["installationId"] = id
		}
	} else if !oneOf("install", "update")(q.Target) {
		return failure("invalid")
	}
	if q.Action == "start" {
		token := q.Input["token"]
		if token == "" || len(token) > 128 {
			return failure("invalid")
		}
		body["preparationToken"] = token
	}
	raw, reason := exchange(ctx, port, "POST", path+"/"+q.Target+"/"+q.Action, body)
	if reason != "" {
		if q.Action == "prepare" && reason == "offline" && ctx.Err() == context.DeadlineExceeded {
			return failure("prefAgentPrepareTimeout")
		}
		return mutationError(reason)
	}

	if q.Action == "prepare" {
		var result preview
		if json.Unmarshal(raw, &result) != nil || result.Provider != q.ID || result.Operation != q.Target ||
			result.Expires <= time.Now().UnixMilli() || result.Token == "" || len(result.Token) > 128 ||
			result.Command == "" || result.Warnings == nil || result.Shell == nil ||
			q.Protocol == 2 && (result.Footprint == nil || len(result.Affected) == 0) {
			return failure("invalid")
		}
		if len(result.Holders) > 0 {
			return failure("prefInstallHeld")
		}
		return Reply{Info: result}
	}
	var status installStatus
	if json.Unmarshal(raw, &status) != nil || !complete(&status) || !status.started(q) {
		return mutationError("invalid")
	}
	return Reply{Info: status}
}

// Немедленные действия используют отдельную очередь и собственное подтверждение.
// Команда не может подменить адрес или попасть в очередь общего применения.
func action(ctx context.Context, port int, q Query) Reply {
	if port == 0 {
		return failure("settingsDemoOnly")
	}

	switch q.Resource {
	case "storage":
		return storageAction(ctx, port, q)
	case "tracker":
		return trackerSetup(ctx, port, q)
	case "github", "telegram":
		return changeChannel(ctx, port, q)
	case "packages":
		return packages(ctx, port, q)
	case "devices":
		return deviceAction(ctx, port, q)
	case "access":
		return accessAction(ctx, port, q)
	case "quotaLogin":
		return quotaLogin(ctx, port, q)
	case "installation":
		return install(ctx, port, q)
	case "version":
		if q.Action == "check" {
			return version(ctx, port, true)
		}
	}
	return failure("invalid")
}
