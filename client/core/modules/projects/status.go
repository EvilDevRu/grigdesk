package projects

import (
	"context"
	"encoding/json"
	"net/url"
	"path"
	"sync"
	"time"
)

const checkPath = "/api/project-tools/repositories/check"

// DemoGit даёт статус из виртуальной копии редактора. В рабочем режиме
// эта функция не вызывается даже при недоступности модуля «Код».
type DemoGit func(context.Context, string, string, string) any

type inspection struct {
	Key    string `json:"key"`
	Dir    string `json:"dir"`
	State  string `json:"state"`
	Branch string `json:"branch,omitempty"`
	Files  *int   `json:"files,omitempty"`
	Fresh  int    `json:"fresh"`
}

type file struct {
	Path   string
	Status string
}

type snapshot struct {
	Branch   *string
	Files    []file
	Staged   []file
	Tracking struct{ Detached bool }
}

// Путь может одновременно находиться в индексе и рабочем дереве.
// Считаем его один раз и отличаем пустой снимок от недоступного Git.
func (v *inspection) summarize(data snapshot) {
	if data.Branch == nil || data.Files == nil || data.Staged == nil {
		return
	}

	names := map[string]bool{}

	for _, group := range [][]file{data.Files, data.Staged} {
		for _, item := range group {
			if item.Path == "" || item.Status == "" {
				return
			}

			names[item.Path] = names[item.Path] || item.Status == "A" || item.Status == "U"
		}
	}

	v.Branch = *data.Branch

	if data.Tracking.Detached {
		v.Branch = "HEAD"
	}

	size := len(names)
	v.Files = &size

	for _, fresh := range names {
		if fresh {
			v.Fresh++
		}
	}
}

// Статус запрашиваем для дерева из паспорта, включая связанный worktree.
// Без root сервер выбрал бы первое дерево, иногда совсем другую ветку.
func (v *inspection) readGit(ctx context.Context, port int, id, key string) {
	limited, cancel := context.WithTimeout(ctx, 6*time.Second)
	defer cancel()
	params := url.Values{
		"repo": {key},
		"root": {path.Clean(v.Dir)},
	}
	endpoint := "/api/code/" + id + "/git?" + params.Encode()
	var data snapshot

	if exchange(limited, port, "GET", endpoint, nil, &data) == "" {
		v.summarize(data)
	}
}

// Проверка пути и Git независимы: обычная папка не получает зелёную
// галочку «без изменений». Диск проверяет сервер, в том числе для черновика.
func inspect(ctx context.Context, port int, q Query) Reply {
	dirs := make([]map[string]string, len(q.Repos))

	for i, row := range q.Repos {
		dirs[i] = map[string]string{"dir": row.Dir}
	}

	var out struct{ Results []struct{ Dir, State string } }

	if failure := exchange(ctx, port, "POST", checkPath, object{"repos": dirs}, &out); failure != "" {
		return Reply{Error: failure}
	}
	if out.Results == nil || len(out.Results) != len(q.Repos) {
		return Reply{Error: "invalid"}
	}

	rows := make([]inspection, len(q.Repos))
	work := make(chan int, len(rows))

	for i, item := range out.Results {
		if item.Dir != q.Repos[i].Dir {
			return Reply{Error: "invalid"}
		}

		rows[i] = inspection{
			Key:   q.Repos[i].Key,
			Dir:   item.Dir,
			State: item.State,
		}

		switch item.State {
		case "git", "worktree":
			if q.Kind == "status" {
				work <- i
			}
		case "missing", "file", "dir", "denied", "timeout":
		default:
			return Reply{Error: "invalid"}
		}
	}

	close(work)

	// Один /git уже запускает несколько процессов. Ограничиваем число
	// одновременных репозиториев и прекращаем очередь при смене карточки.
	var group sync.WaitGroup

	for range min(3, len(work)) {
		group.Go(func() {
			for i := range work {
				if ctx.Err() != nil {
					return
				}

				rows[i].readGit(ctx, port, q.Project, q.Repos[i].Key)
			}
		})
	}

	group.Wait()

	return Reply{Data: rows}
}

// Автономный редактор хранит свой тип ответа. Через его публичный JSON
// берём только поля, которые получает клиент от обычного сервера.
func (d *demo) inspect(ctx context.Context, q Query) Reply {
	rows := make([]inspection, len(q.Repos))

	for i, row := range q.Repos {
		rows[i] = inspection{
			Key:   row.Key,
			Dir:   row.Dir,
			State: "git",
		}

		if q.Kind == "status" && d.git != nil {
			var data snapshot
			raw, _ := json.Marshal(d.git(ctx, q.Project, row.Key, row.Dir))

			if json.Unmarshal(raw, &data) == nil {
				rows[i].summarize(data)
			}
		}
	}

	return Reply{Data: rows}
}
