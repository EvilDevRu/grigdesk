package settings

import (
	"context"
	"encoding/json"
	"time"
)

type installation struct {
	Protocol  int  `json:"lifecycleProtocol"`
	Install   bool `json:"canInstall"`
	Update    bool `json:"canUpdate"`
	Reinstall bool `json:"canReinstall"`
	Uninstall bool `json:"canUninstall"`
	Inventory struct {
		Selected string `json:"selectedId"`
	} `json:"inventory"`
}

type notice struct {
	Message string `json:"message"`
}

type preview struct {
	Provider  string     `json:"providerId"`
	Operation string     `json:"operation"`
	Token     string     `json:"token"`
	Expires   int64      `json:"expiresAt"`
	Command   string     `json:"command"`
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

type installJob struct {
	Provider  string `json:"providerId"`
	Operation string `json:"operation"`
	Status    string `json:"status"`
	Stage     string `json:"stage"`
	After     string `json:"after"`
}

type installStatus struct {
	Active *installJob           `json:"active"`
	Recent map[string]installJob `json:"recent"`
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
	if json.Unmarshal(raw, &status) != nil || !complete(&status) {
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
	case "installation":
		return install(ctx, port, q)
	case "version":
		if q.Action == "check" {
			return version(ctx, port, true)
		}
	}
	return failure("invalid")
}
