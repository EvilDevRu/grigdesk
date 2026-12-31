package settings

import (
	"context"
	"encoding/json"
)

type device struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	Scope      string `json:"scope"`
	LastSeenAt int64  `json:"lastSeenAt"`
	RevokedAt  int64  `json:"revokedAt"`
}

type deviceList struct {
	Current  string `json:"currentDeviceId"`
	Listener struct {
		State     string   `json:"state"`
		Address   string   `json:"address"`
		Addresses []string `json:"addresses"`
	} `json:"listener"`
	Devices []device `json:"devices"`
}

type session struct {
	Executor string `json:"executor"`
	Model    string `json:"model"`
	Busy     bool   `json:"busy"`
	Alive    bool   `json:"alive"`
	Running  bool   `json:"running"`
	Sleeping bool   `json:"sleeping"`
}

type pool struct {
	Live      int       `json:"live"`
	Pooled    int       `json:"pooledLive"`
	Unlimited int       `json:"unlimitedLive"`
	Max       int       `json:"maxSessions"`
	Sessions  []session `json:"sessions"`
}

type release struct {
	Running struct {
		Version string `json:"productVersion"`
		Started string `json:"startedAt"`
	} `json:"running"`
	Latest struct {
		Version string `json:"version"`
	} `json:"latest"`
	Update        bool      `json:"updateAvailable"`
	Checked       string    `json:"checkedAt"`
	Error         *struct{} `json:"checkError"`
	InstallerOnly bool      `json:"installerOnly,omitempty"`
}

type marketEntry struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	License    string `json:"license"`
	Repository string `json:"repository"`
	Origin     string `json:"origin"`
	Summary    struct {
		RU string `json:"ru"`
		EN string `json:"en"`
	} `json:"summary"`
	Source   repository     `json:"source"`
	Archived bool           `json:"archived"`
	Latest   *packageTarget `json:"latest"`
}

type market struct {
	State   string `json:"state"`
	Catalog struct {
		Plugins []marketEntry `json:"plugins"`
	} `json:"catalog"`
}

type inventory struct {
	State   string `json:"state"`
	Note    string `json:"note"`
	Servers []struct {
		Name  string `json:"name"`
		Scope string `json:"scope"`
		State string `json:"state"`
	} `json:"servers"`
}

// В POST проверки версии нет команды обновления. И ручной запрос, и чтение
// кэша проходят один декодер без публикации путей установки и журналов.
func version(ctx context.Context, port int, check bool) Reply {
	path, method := "/api/system/version", "GET"
	if check {
		method, path = "POST", path+"/check"
	}
	raw, reason := exchange(ctx, port, method, path, fields{})
	if reason != "" {
		return failure(reason)
	}

	var status struct {
		release
		Capability struct {
			Kind     string `json:"kind"`
			CanCheck *bool  `json:"canCheck"`
		} `json:"updateCapability"`
	}
	if json.Unmarshal(raw, &status) != nil || status.Running.Version == "" {
		return failure("invalid")
	}

	capability := status.Capability
	status.InstallerOnly = capability.Kind == "package" && capability.CanCheck != nil && !*capability.CanCheck

	return Reply{Info: status.release}
}

// Адреса для справочных страниц фиксированы. Явное обновление каталога
// и запрос состояния MCP выполняются только для выбранного раздела.
func details(ctx context.Context, port int, q Query) Reply {
	var path string
	var value any
	switch q.Resource {
	case "devices":
		path, value = "/api/devices", &deviceList{}
	case "access":
		if q.ID == "" {
			return failure("invalid")
		}
		path, value = "/api/providers/"+q.ID+"/access-profiles", &accessList{}
	case "mcp":
		if q.ID == "" {
			return failure("invalid")
		}
		path, value = "/api/providers/"+q.ID+"/mcp", &inventory{}
	case "market":
		path, value = "/api/plugin-catalog", &market{}
	case "processes":
		path, value = "/api/chat/sessions", &pool{}
	case "version":
		return version(ctx, port, false)
	case "installation":
		path, value = "/api/providers/installations/v2/current", &installStatus{}
	default:
		return failure("invalid")
	}
	if q.Action == "refresh" && (q.Resource == "market" || q.Resource == "mcp") {
		path += "?refresh=1"
	}
	raw, reason := exchange(ctx, port, "GET", path, nil)
	if reason != "" {
		return failure(reason)
	}
	if json.Unmarshal(raw, value) != nil || !complete(value) {
		return failure("invalid")
	}
	return Reply{Info: value}
}

// Пустой список — корректный ответ, отсутствующий список — несовместимая
// схема. Во втором случае интерфейс не должен разрешать изменения.
func complete(value any) bool {
	switch data := value.(type) {
	case *deviceList:
		return data.Devices != nil
	case *accessList:
		return data.Profiles != nil && data.Methods != nil
	case *inventory:
		return data.Servers != nil
	case *market:
		for i := range data.Catalog.Plugins {
			entry := &data.Catalog.Plugins[i]
			if entry.Archived || !identifier.MatchString(entry.ID) || !gitSource(entry.Source.URL) ||
				entry.Latest == nil || !entry.Latest.valid() {
				entry.Source.URL = ""
			}
		}
		return oneOf("fresh", "stale", "unavailable", "unconfigured")(data.State)
	case *pool:
		return data.Sessions != nil
	case *installStatus:
		return data.Recent != nil
	}
	return false
}
