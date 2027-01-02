package settings

import (
	"context"
	"encoding/json"
)

const speechInstallPath = "/api/settings/speech/installation"

// Установщик возвращает только состояние для карточки. Технический вывод,
// ошибки дочерних процессов и пути на сервере в окно не передаются.
func speechInstallStatus(raw []byte) Reply {
	var state struct {
		Managed   *bool
		Installed *bool
		Job       json.RawMessage
	}
	if json.Unmarshal(raw, &state) != nil || state.Managed == nil || state.Installed == nil || state.Job == nil {
		return failure("invalid")
	}
	info := fields{"managed": *state.Managed, "installed": *state.Installed}
	if string(state.Job) != "null" {
		var job struct {
			Status     string
			Stage      string
			Operation  string
			Dependency string
		}
		if json.Unmarshal(state.Job, &job) != nil ||
			!oneOf("install", "update", "uninstall")(job.Operation) ||
			!oneOf("running", "succeeded", "failed", "interrupted")(job.Status) ||
			!oneOf("environment", "packages", "model", "gpu", "verification", "removal", "done")(job.Stage) {
			return failure("invalid")
		}
		info["status"] = job.Status
		info["stage"] = job.Stage
		if oneOf("ffmpeg", "python_venv")(job.Dependency) {
			info["dependency"] = job.Dependency
		}
	}
	return Reply{Info: info}
}

// Команда допускает только известную модель. Удаление выключает окружение
// целиком и не принимает имени файла или дополнительных параметров.
func speechInstallation(ctx context.Context, port int, q Query) Reply {
	method, path := "GET", speechInstallPath
	body := fields{}
	if q.ID != "" && (!speechID(q.ID) || q.ID == "browser") {
		return failure("invalid")
	}

	if q.Kind == "action" {
		if !oneOf("install", "update", "uninstall")(q.Action) {
			return failure("invalid")
		}
		method = "POST"
		path += "/" + q.Action
		if q.ID != "" {
			body["driver"] = q.ID
		}
		if q.Action != "uninstall" {
			if q.Target == "" || !speechModelID(q.Target) || q.ID == "" && !legacyModel(q.Target) {
				return failure("invalid")
			}
			body["modelId"] = q.Target
		}
	} else if q.Kind != "read" {
		return failure("invalid")
	} else if q.ID != "" {
		path += "?driver=" + q.ID
	}

	raw, reason := exchange(ctx, port, method, path, body)
	if reason != "" {
		return failure(reason)
	}
	return speechInstallStatus(raw)
}
