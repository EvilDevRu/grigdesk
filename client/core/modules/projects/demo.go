package projects

import (
	"context"
	"encoding/json"
	"path"
	"slices"
	"sync"
	"time"

	"grigdesk.local/tools/client/core/catalog"
)

type demo struct {
	sync.Mutex
	git      DemoGit
	projects []project
	factory  config
	deleted  map[string]bool
}

func ptr[T any](value T) *T {
	return &value
}

// Пустые массивы в новом паспорте позволяют сразу открыть форму
// без отдельных условий для ещё не добавленных тегов и путей.
func empty(id string) project {
	return project{
		ID:          id,
		Title:       id,
		Description: ptr(""),
		Tags:        []string{},
		Repos:       []repository{},
		Revision:    ptr(0),
		Profile: profile{
			PathsSource: "passport",
			Repos:       []ref{},
		},
		Warnings: []string{},
	}
}

// Проекты совпадают с каталогом чатов. У Atlas есть один фиксированный
// путь и одна дополнительная копия, чтобы в демо можно было проверить оба случая.
func (d *demo) start() {
	d.deleted = map[string]bool{}

	for _, row := range catalog.Sample().Projects {
		p := empty(row.ID)
		p.Title, p.Icon = row.Title, row.Icon

		for _, repo := range row.Repos {
			dir := repo.DemoDir

			if dir == "" {
				dir = "/demo/" + p.ID + "/" + repo.Key
			}

			p.Repos = append(p.Repos, repository{ref{repo.Key, dir}, true})
		}

		if len(p.Repos) > 0 {
			p.DefaultRepoKey = ptr(p.Repos[0].Key)

			if p.ID == "atlas" {
				p.Description = ptr("Mobile · API")
				p.Tags = []string{"mobile", "api"}
				p.Profile = profile{
					Present:     true,
					Readable:    ptr(true),
					PathsSource: "profile",
					Repos:       []ref{p.Repos[0].ref},
				}
			}
		}

		d.projects = append(d.projects, p)
	}

	sample := empty("archive")
	sample.Title = "Archive"
	sample.ArchivedAt = "2026-01-01T00:00:00Z"
	d.projects = append(d.projects, sample)
	d.factory.Runners = map[string]string{
		"PROJECT_RUNNER_PRIMARY":     "codex",
		"PROJECT_RUNNER_FAILOVER":    "claude",
		"STAGE_REVIEW_PRIMARY":       "claude",
		"MODEL_REVIEW_CLAUDE_FAMILY": "sonnet",
		"MODEL_DEFAULT_CODEX_SPEED":  "standard",
		"MODEL_DEFAULT_CODEX_EFFORT": "high",
		"MODEL_DEFAULT_CODEX_EXACT":  "GPT-5.3",
	}
	d.factory.Variables.ProfileSh = []variable{
		{
			Name:     "PROFILE_CTX",
			Value:    ptr("Atlas"),
			Editable: true,
		},
		{
			Name:     "PROFILE_LOOP_MAX_ROUNDS",
			Value:    ptr("4"),
			Editable: true,
		},
	}
	d.factory.Variables.Dashboard = []variable{
		{
			Name:   "FACTORY_STAND_URL",
			Reason: "file_missing",
		},
	}
}

// Публикуем только активные проекты. Путь пользователя — ключ виртуального
// дерева редактора, он никогда не открывается в файловой системе устройства.
func (d *demo) publish() {
	active := []catalog.Project{}

	for _, item := range d.projects {
		if item.ArchivedAt != "" {
			continue
		}

		p := catalog.Project{
			ID:    item.ID,
			Title: item.Title,
			Icon:  item.Icon,
			Repos: []catalog.Repository{},
		}

		for _, repo := range item.Repos {
			p.Repos = append(p.Repos, catalog.Repository{
				Key:     repo.Key,
				DemoDir: repo.Dir,
			})
		}

		active = append(active, p)
	}

	catalog.ReplaceSampleProjects(active)
}

// Ответы не ссылаются на изменяемый список: сериализация для QML происходит
// после освобождения блокировки, одновременно со следующими запросами.
func (d *demo) respond(ctx context.Context, q Query) Reply {
	d.Lock()
	defer d.Unlock()

	if d.deleted == nil {
		d.start()
	}
	switch q.Kind {
	case "list":
		return Reply{Data: slices.Clone(d.projects)}
	case "check", "status":
		return d.inspect(ctx, q)
	}

	index := slices.IndexFunc(d.projects, func(p project) bool {
		return p.ID == q.Project
	})

	if q.Kind == "create" {
		if index >= 0 || d.deleted[q.Project] {
			return Reply{Error: "projectExists"}
		}

		index = len(d.projects)
		d.projects = append(d.projects, empty(q.Project))
	} else if index < 0 {
		return Reply{Error: "projectExpired"}
	}

	p := d.projects[index]

	switch q.Kind {
	case "detail":
		return Reply{Data: p}
	case "dependencies":
		rows := []dependency{}
		if p.Profile.Present {
			rows = append(rows, dependency{
				Kind:  "routes",
				Count: 2,
				Items: []string{"review", "test"},
			})
		}
		return Reply{Data: dependencies{rows, ptr(true), ptr(p.ArchivedAt != ""), []string{}}}
	case "config", "configure":
		if !p.Profile.Present || p.ArchivedAt != "" {
			return Reply{Error: "projectNoProfile"}
		}
		return d.configure(q)
	}

	return d.write(index, p, q)
}

// Те же ограничения на фиксированный префикс, версию и архив действуют
// при ручной проверке интерфейса без локального сервера.
func (d *demo) write(index int, p project, q Query) Reply {
	archived := p.ArchivedAt != ""

	if q.Revision != nil && *q.Revision != *p.Revision ||
		archived != (q.Kind == "restore" || q.Kind == "delete") {
		return Reply{Error: "projectConflict"}
	}
	switch q.Kind {
	case "delete":
		d.deleted[p.ID] = true
		d.projects = slices.Delete(d.projects, index, index+1)
		d.publish()
		return Reply{Data: true}
	case "archive":
		p.ArchivedAt = time.Now().UTC().Format(time.RFC3339)
	case "restore":
		p.ArchivedAt = ""
	default:
		form := q.Passport
		for i, row := range p.Profile.Repos {
			if len(form.Repos) <= i || row != form.Repos[i] {
				return Reply{Error: "projectFixed"}
			}
		}
		p.Title, p.Description, p.Tags = form.Title, form.Description, form.Tags
		p.DefaultRepoKey = form.DefaultRepoKey
		if len(form.Icon) > 0 {
			_ = json.Unmarshal(form.Icon, &p.Icon)
		}
		p.Repos = []repository{}
		for _, row := range form.Repos {
			row.Dir = path.Clean(row.Dir)
			p.Repos = append(p.Repos, repository{row, true})
		}
	}

	p.Revision = ptr(*p.Revision + 1)
	d.projects[index] = p
	d.publish()

	return Reply{Data: p}
}

// В демо нет файлов профиля. Проверяем те же группы и обновляем снимок
// заменой указателей, не меняя значения уже возвращённых полей.
func (d *demo) configure(q Query) Reply {
	if q.Kind == "config" {
		return Reply{Data: d.factory.groups()}
	}

	group, failure := q.Edit.resolve(d.factory.groups())

	if failure != "" {
		return Reply{Error: failure}
	}
	for key, value := range q.Edit.To {
		if group.Kind == "variable" {
			for i, v := range d.factory.Variables.ProfileSh {
				if v.Name == key {
					d.factory.Variables.ProfileSh[i].Value = ptr(value)
				}
			}
		} else {
			d.factory.Runners[key] = value
		}
	}

	return Reply{Data: d.factory.groups()}
}
