package catalog

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/json"
	"fmt"
	"slices"
	"sync"
	"time"

	"grigdesk.local/tools/client/core/internal/directory"
	"grigdesk.local/tools/client/core/platform/api"
	"grigdesk.local/tools/client/core/platform/transport"
)

//go:embed catalog.json
var sample []byte

var directorySample struct {
	sync.RWMutex
	projects []Project
}

// ReplaceSampleProjects публикует отдельный снимок активных демопроектов.
// Паспорт, чаты и редактор работают с одними путями, не касаясь диска.
func ReplaceSampleProjects(rows []Project) {
	directorySample.Lock()
	defer directorySample.Unlock()

	directorySample.projects = cloneProjects(rows)
}

// Копируем и вложенные списки, чтобы потребители каталога не могли
// переименовать папки уже выданного снимка из другого запроса.
func cloneProjects(rows []Project) []Project {
	result := slices.Clone(rows)

	for i, row := range result {
		result[i].Repos = slices.Clone(row.Repos)
	}

	return result
}

// Sample возвращает свежий набор демонстрационных данных. Изменения каталога
// в автономном окне не попадают в ответы реального подключения.
func Sample() Catalog {
	var c Catalog
	json.Unmarshal(sample, &c)

	directorySample.RLock()
	defer directorySample.RUnlock()

	if directorySample.projects != nil {
		c.Projects = cloneProjects(directorySample.projects)
	}

	return c
}

// SampleAttempt даёт очереди и карточке стенда один адрес примера.
// Нумерация следует исходному каталогу до фильтрации и сортировки.
func SampleAttempt(index int) string {
	return fmt.Sprintf("a_%032d", index+1)
}

type Project struct {
	ID             string       `json:"id"`
	DefaultRepoKey string       `json:"defaultRepoKey,omitempty"`
	Title          string       `json:"title"`
	Icon           ProjectIcon  `json:"icon,omitempty"`
	ArchivedAt     string       `json:"archivedAt,omitempty"`
	Repos          []Repository `json:"repos"`
}

type Repository struct {
	Key     string `json:"key"`
	DemoDir string `json:"-"`
}

type Task struct {
	Profile string `json:"profile"`
	Route   string `json:"route"`
	Running bool   `json:"running"`
	ID      string `json:"id"`
	Title   string `json:"title"`
}

type Catalog struct {
	Commands map[string]directory.CommandList `json:"commands,omitempty"`

	ShowAllModels bool              `json:"showAllModels,omitempty"`
	Models        []directory.Model `json:"models,omitempty"`
	Topbar        []providerMark    `json:"topbar"`
	Updates       []updateTarget    `json:"updates,omitempty"`
	Projects      []Project         `json:"projects,omitempty"`
	Tasks         []Task            `json:"tasks,omitempty"`
}

type Query struct {
	Kind string
}

type providerList struct {
	ShowAllModels bool
	Providers     []directory.Provider
}

// Каталог привязан к исполнителю. Не дублируем список навыков у каждой модели
// и не подмешиваем команды отключённых исполнителей в уже открытый чат.
func (list providerList) commands() map[string]directory.CommandList {
	result := make(map[string]directory.CommandList)
	for _, p := range list.Providers {
		if p.ChatAvailable() && len(p.Commands) > 0 {
			result[p.ID] = p.Commands
		}
	}
	return result
}

type providerMark struct {
	ID              string `json:"id"`
	Name            string `json:"name"`
	Color           string `json:"color"`
	QuotaLogin      string `json:"quotaLogin,omitempty"`
	UpdateAvailable bool   `json:"updateAvailable"`
}

// Состав панели задают карточки исполнителей. Список моделей и наличие
// замера не влияют на порядок знаков и доступ к строке лимитов.
func (list providerList) topbar() []providerMark {
	marks := make([]providerMark, 0, len(list.Providers))
	seen := make(map[string]bool)
	for _, item := range list.Providers {
		if !item.InTopbar() || seen[item.ID] {
			continue
		}

		seen[item.ID] = true
		name, color := item.Identity()
		if name == "" {
			name = item.ID
		}
		marks = append(marks, providerMark{
			ID:              item.ID,
			Name:            name,
			Color:           color,
			QuotaLogin:      item.QuotaLogin(item.ID),
			UpdateAvailable: item.UpdateAvailable,
		})
	}
	return marks
}

type updateTarget struct {
	ID           string                  `json:"id"`
	Name         string                  `json:"name"`
	Color        string                  `json:"color"`
	Version      string                  `json:"version"`
	Latest       string                  `json:"latest"`
	Installation *directory.Installation `json:"installation"`
}

// Обновление установленного CLI возможно и до входа в учётную запись.
// Не добавляем такие программы в модели чата и не передаём команды установки.
func (list providerList) updates() []updateTarget {
	var targets []updateTarget
	for _, item := range list.Providers {
		if item.ID == "" || !item.UpdateAvailable || item.Installation == nil || !item.Installation.Update {
			continue
		}
		name, color := item.Identity()
		targets = append(targets, updateTarget{
			ID:           item.ID,
			Name:         name,
			Color:        color,
			Version:      item.Version,
			Latest:       item.Latest,
			Installation: item.Installation,
		})
	}
	return targets
}

// Каталог исполнителей может содержать настройки и сведения об учётных записях.
// Оставляем только доступные для чата модели и режимы с поддержкой данного клиента.
func Models(data []byte) []directory.Model {
	var reply providerList
	if json.Unmarshal(data, &reply) != nil {
		return nil
	}

	return directory.AvailableModels(reply.Providers)
}

// При холодном старте проверка локальных исполнителей может занять до двух минут.
// Срок ожидания моделей совпадает с REGISTRY_WAIT_TIMEOUT_MS в web/src/stores/providers.ts.
func Timeout(query Query) time.Duration {
	if query.Kind == "list" {
		return 3 * time.Minute
	}

	return 15 * time.Second
}

// Шапка и выбор модели ждут готовый снимок одной серверной проверки. Быстрый
// ответ без wait может быть пустым даже при рабочей подписке на providers-update.
func Load(ctx context.Context, port int, query Query) api.Page[Catalog] {
	if query.Kind != "list" && query.Kind != "workspace" {
		return api.Page[Catalog]{Error: "invalid"}
	}
	if port == 0 {
		data := Sample()
		if query.Kind == "workspace" {
			return api.Page[Catalog]{Rows: Catalog{
				Projects: data.Projects,
				Tasks:    data.Tasks,
			}}
		}

		return api.Page[Catalog]{Rows: Catalog{
			ShowAllModels: data.ShowAllModels,
			Commands:      data.Commands,
			Models:        data.Models,
		}}
	}
	if query.Kind == "workspace" {
		return loadWorkspace(ctx, port)
	}

	var reply providerList
	if failure := api.Read(ctx, port, "/api/providers?wait=1", nil, &reply); failure != "" {
		return api.Page[Catalog]{Error: failure}
	}
	if reply.Providers == nil {
		return api.Page[Catalog]{Error: "invalid"}
	}

	return api.Page[Catalog]{Rows: Catalog{
		ShowAllModels: reply.ShowAllModels,
		Commands:      reply.commands(),
		Models:        directory.AvailableModels(reply.Providers),
		Topbar:        reply.topbar(),
		Updates:       reply.updates(),
	}}
}

// Проекты и задачи доступны независимо от запуска исполнителей. Сохраняем
// частичный ответ, при отказе обоих запросов сообщаем об ошибке проектов.
func loadWorkspace(ctx context.Context, port int) api.Page[Catalog] {
	var projects struct{ Projects []Project }
	projectError := api.Read(ctx, port, "/api/projects", nil, &projects)
	var data Catalog
	if projectError == "" {
		data.Projects = projects.Projects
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
	raw, taskError := transport.Get(ctx, port, "/api/tasks")
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	if taskError != "" || !json.Valid(raw) || decoder.Decode(&tasks) != nil {
		return api.Page[Catalog]{Rows: data, Error: projectError}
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
	return api.Page[Catalog]{Rows: data}
}
