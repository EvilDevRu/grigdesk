package settings

import (
	"context"
	"encoding/json"
	"net/url"
	"regexp"
	"strings"
	"unicode"
)

const packagesPath = "/api/plugin-installs"

var (
	jobID         = pattern("(?i)^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$")
	stableVersion = pattern(`^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$`)
	commitID      = pattern("^[a-f0-9]{40}([a-f0-9]{24})?$")
	reviewID      = pattern("^[a-f0-9]{64}$")
	shortGit      = regexp.MustCompile(`^[a-zA-Z0-9._][a-zA-Z0-9._-]*@[a-zA-Z0-9.][a-zA-Z0-9.-]*:[\w.~/-]+$`)
)

type repository struct {
	URL string `json:"url"`
}

type packageTarget struct {
	Version string `json:"version"`
	SHA     string `json:"sha"`
}

type packageRecord struct {
	Source          repository `json:"source"`
	Version         string     `json:"version"`
	LocalChanges    bool       `json:"localChanges"`
	UpdateAvailable bool       `json:"updateAvailable"`
	RestartRequired bool       `json:"restartRequired"`
}

type packageReview struct {
	ID          string        `json:"id"`
	Name        string        `json:"name"`
	Version     string        `json:"version"`
	Description string        `json:"description"`
	Source      repository    `json:"source"`
	Target      packageTarget `json:"target"`
	HasServer   bool          `json:"hasServer"`
	HasWeb      bool          `json:"hasWeb"`
	Replaces    struct {
		Kind    string `json:"kind"`
		Version string `json:"version"`
		Changed bool   `json:"sourceChanged"`
	} `json:"replaces"`
	Warnings []string `json:"warnings"`
	Changes  *struct {
		Sensitive []string `json:"sensitive"`
		Truncated bool     `json:"truncated"`
		Commits   []struct {
			Subject string `json:"subject"`
		} `json:"commits"`
		Files []struct {
			Path   string `json:"path"`
			Status string `json:"status"`
		} `json:"files"`
	} `json:"changes"`
}

type packageJob struct {
	ID              string         `json:"id"`
	Kind            string         `json:"kind"`
	Plugin          string         `json:"pluginId"`
	Status          string         `json:"status"`
	Stage           string         `json:"stage"`
	Percent         *int           `json:"percent"`
	Revision        int64          `json:"revision"`
	Preview         *packageReview `json:"preview"`
	Token           string         `json:"reviewToken"`
	ReplaceModified bool           `json:"replaceModified"`
	Error           *struct {
		Code string `json:"code"`
	} `json:"error"`
}

type packageHealth struct {
	Unsupported bool `json:"unsupported,omitempty"`
}

// В окно передаём только известное ограничение платформы. Другие ошибки
// по-прежнему блокируют установку и требуют проверки журнала на сервере.
func (h *packageHealth) UnmarshalJSON(data []byte) error {
	var source struct{ Code string }
	if err := json.Unmarshal(data, &source); err != nil {
		return err
	}
	h.Unsupported = source.Code == "platform_unsupported"
	return nil
}

type packageState struct {
	Job      *packageJob    `json:"job"`
	Recovery *packageHealth `json:"recoveryError"`
}

// Вводим только адрес источника, без пароля и параметров запроса.
// Каталоги файловой системы сервера из окна клиента не выбираются.
func gitSource(value string) bool {
	if value == "" || len(value) > 512 || strings.ContainsAny(value, "?#\\") ||
		strings.IndexFunc(value, unicode.IsSpace) >= 0 {
		return false
	}
	if shortGit.MatchString(value) {
		_, path, _ := strings.Cut(value, ":")
		return !strings.HasPrefix(path, "-") && !strings.Contains("/"+path+"/", "/../")
	}

	parsed, err := url.Parse(value)
	if err != nil || parsed.Hostname() == "" || parsed.Path == "" || parsed.Path == "/" {
		return false
	}
	if parsed.Scheme == "https" {
		return parsed.User == nil
	}
	_, password := parsed.User.Password()
	return parsed.Scheme == "ssh" && !password && !strings.HasPrefix(parsed.User.Username(), "-")
}

func (v packageTarget) valid() bool {
	return len(v.Version) <= 128 && stableVersion(v.Version) && commitID(v.SHA)
}

// Номер задания и содержимое предпросмотра приходят с сервера. Для
// неподдерживаемой замены остаётся отмена, но подтверждение недоступно.
func (j *packageJob) validate() bool {
	if !jobID(j.ID) || !oneOf("install", "update", "rollback")(j.Kind) ||
		!oneOf("running", "ready", "awaiting_restart", "applying", "done", "failed",
			"cancelled", "interrupted", "recovery_required")(j.Status) {
		return false
	}

	p := j.Preview
	if j.Status != "ready" || j.ReplaceModified || !reviewID(j.Token) || p == nil ||
		!identifier.MatchString(p.ID) || p.ID != j.Plugin && j.Plugin != "" || !gitSource(p.Source.URL) ||
		!p.Target.valid() || p.Target.Version != p.Version || p.Warnings == nil ||
		!oneOf("managed", "unmanaged", "none")(p.Replaces.Kind) {
		j.Token = ""
		j.Preview = nil
	}
	return true
}

// Принимаем только штатные ответы установки. Вывод git и npm не передаётся
// в окно. Для чтения допускается пустой текущий журнал, для POST нужен job.
func packageStatus(data []byte, target string, read bool) Reply {
	// Только явный job: null означает отсутствие задания. Пропущенное
	// поле оставит пустую структуру, которая не пройдёт проверку ID.
	status := packageState{Job: &packageJob{}}
	if json.Unmarshal(data, &status) != nil || status.Job == nil && (!read || target != "") ||
		status.Job != nil && (!status.Job.validate() || target != "" && target != status.Job.ID) {
		if read {
			return failure("invalid")
		}
		return mutationError("invalid")
	}
	if status.Recovery != nil && status.Job != nil {
		status.Job.Token = ""
	}
	return Reply{Info: status}
}

// Набор версий запрашивается явно. Сохраняем пару версия и точный коммит,
// чтобы перенос тега между показом списка и подготовкой не менял выбор.
func versions(data []byte) Reply {
	var list struct {
		Source   repository      `json:"source"`
		Versions []packageTarget `json:"versions"`
	}
	if json.Unmarshal(data, &list) != nil || !gitSource(list.Source.URL) {
		return failure("invalid")
	}
	if len(list.Versions) == 0 {
		return failure("prefNoVersions")
	}
	for _, entry := range list.Versions {
		if !entry.valid() {
			return failure("invalid")
		}
	}
	return Reply{Info: list}
}

// Для обновления используем привязанный сервером источник, а каталог
// фиксирует ожидаемый id. Принудительной замены локальных правок здесь нет.
func packageRequest(q Query) (string, fields) {
	source := strings.TrimSpace(q.Input["url"])
	switch q.Action {
	case "versions":
		if gitSource(source) {
			return "/versions", fields{"url": source}
		}
	case "prepare", "update":
		version := packageTarget{Version: q.Input["version"], SHA: q.Input["sha"]}
		if !version.valid() {
			return "", nil
		}
		body := fields{"version": version.Version, "expectedSha": version.SHA}
		if q.Action == "update" && q.ID != "" {
			return "/plugins/" + q.ID + "/update", body
		}
		if q.Action == "prepare" && gitSource(source) {
			body["url"] = source
			if q.ID != "" {
				body["expectedId"] = q.ID
			}
			return "/jobs", body
		}
	case "apply":
		if jobID(q.Target) && reviewID(q.Input["token"]) {
			return "/jobs/" + q.Target + "/apply", fields{"reviewToken": q.Input["token"]}
		}
	case "cancel":
		if jobID(q.Target) {
			return "/jobs/" + q.Target + "/cancel", fields{}
		}
	}
	return "", nil
}

// Закрытие формы не останавливает серверное задание. Повторный вход
// считывает его состояние и не создаёт ещё одну установку.
func packages(ctx context.Context, port int, q Query) Reply {
	if q.Kind == "read" {
		path := "/jobs/current"
		if q.ID != "" {
			if !jobID(q.ID) {
				return failure("invalid")
			}
			path = "/jobs/" + q.ID
		}
		raw, reason := exchange(ctx, port, "GET", packagesPath+path, nil)
		if reason != "" {
			return failure(reason)
		}
		return packageStatus(raw, q.ID, true)
	}

	path, body := packageRequest(q)
	if path == "" {
		return failure("invalid")
	}
	raw, reason := exchange(ctx, port, "POST", packagesPath+path, body)
	if q.Action == "versions" {
		if reason != "" {
			return failure(reason)
		}
		return versions(raw)
	}
	if reason != "" {
		return mutationError(reason)
	}
	return packageStatus(raw, q.Target, false)
}
