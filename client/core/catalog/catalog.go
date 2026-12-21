package catalog

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/json"

	"grigdesk.local/tools/client/core/internal/directory"
	"grigdesk.local/tools/client/core/platform/api"
	"grigdesk.local/tools/client/core/platform/transport"
)

//go:embed catalog.json
var sample []byte

// Sample возвращает свежий набор демонстрационных данных.
// Действия над чатом не меняют доступные другим разделам проекты и модели.
func Sample() Catalog {
	var c Catalog
	json.Unmarshal(sample, &c)
	return c
}

type Project struct {
	ID         string      `json:"id"`
	Title      string      `json:"title"`
	Icon       ProjectIcon `json:"icon,omitempty"`
	ArchivedAt string      `json:"archivedAt,omitempty"`
	Repos      []struct {
		Key string `json:"key"`
	} `json:"repos"`
}

type Task struct {
	Profile string `json:"profile"`
	Route   string `json:"route"`
	Running bool   `json:"running"`
	ID      string `json:"id"`
	Title   string `json:"title"`
}

type Catalog struct {
	ShowAllModels bool              `json:"showAllModels,omitempty"`
	Models        []directory.Model `json:"models"`
	Projects      []Project         `json:"projects"`
	Tasks         []Task            `json:"tasks"`
}

// Каталог исполнителей может содержать настройки и сведения об учётных записях.
// Оставляем только доступные для чата модели и режимы с поддержкой данного клиента.
func Models(data []byte) []directory.Model {
	var reply struct {
		Providers []directory.Provider
	}
	if json.Unmarshal(data, &reply) != nil {
		return nil
	}

	return directory.AvailableModels(reply.Providers)
}

// Если вспомогательная доска недоступна, переписка и выбор исполнителя остаются доступны.
// Проекты и задачи не подменяются локальными примерами при отказе сервера.
func Load(ctx context.Context, port int) api.Page[Catalog] {
	var data Catalog
	if port == 0 {
		return api.Page[Catalog]{Rows: Sample()}
	}
	providers, failure := transport.Get(ctx, port, "/api/providers")
	if failure != "" {
		return api.Page[Catalog]{Error: failure}
	}
	var visibility struct{ ShowAllModels bool }
	json.Unmarshal(providers, &visibility)
	data.ShowAllModels = visibility.ShowAllModels
	data.Models = Models(providers)

	var projects struct{ Projects []Project }
	if raw, err := transport.Get(ctx, port, "/api/projects"); err == "" {
		if json.Unmarshal(raw, &projects) == nil {
			data.Projects = projects.Projects
		}
	}
	var tasks struct {
		Tasks []struct {
			Task        any
			Title       string
			Profile     string
			Route       string
			DaemonAlive bool
		}
	}
	if raw, err := transport.Get(ctx, port, "/api/tasks"); err == "" && json.Valid(raw) {
		decoder := json.NewDecoder(bytes.NewReader(raw))
		decoder.UseNumber()
		if decoder.Decode(&tasks) != nil {
			return api.Page[Catalog]{Rows: data}
		}
		for _, task := range tasks.Tasks {
			if id, ok := directory.TaskString(task.Task); ok {
				data.Tasks = append(data.Tasks, Task{
					ID:      id,
					Title:   task.Title,
					Profile: task.Profile,
					Route:   task.Route,
					Running: task.DaemonAlive,
				})
			}
		}
	}
	return api.Page[Catalog]{Rows: data}
}
