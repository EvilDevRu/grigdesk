package docker

import (
	"slices"
	"time"
)

// Для примера объём слоёв задан явно. Настоящая панель показывает оценку
// сервера, потому что слои разных образов могут совпадать.
func (e *example) usage() *usage {
	v := e.snapshot()
	u := &usage{
		Source:     "computed",
		ComputedAt: time.Now().Format(time.RFC3339),
		Containers: &disk{
			Total: len(v.Containers),
			Size:  int64(len(v.Containers)) * 8 * mib,
		},
		Images: &disk{
			Total:    len(v.Images),
			Dangling: &untagged{},
		},
		Volumes:  &disk{Total: len(v.Volumes)},
		Networks: &disk{Total: len(v.Networks)},
		BuildCache: &disk{
			Size:        e.cache,
			Reclaimable: e.cache,
		},
	}
	if e.cache > 0 {
		u.BuildCache.Total = 7
	}
	for _, c := range v.Containers {
		if c.State == "exited" {
			u.Containers.Stopped++
			u.Containers.Reclaimable += 8 * mib
		}
	}
	for _, im := range v.Images {
		u.Images.Size += im.Size
		if !im.InUse {
			u.Images.Unused++
			u.Images.Reclaimable += im.Size
			if im.Dangling {
				u.Images.Dangling.Count++
				u.Images.Dangling.Size += im.Size
			}
		}
	}
	for _, vol := range v.Volumes {
		u.Volumes.Size += *vol.Size
		if !vol.InUse {
			u.Volumes.Unused++
			u.Volumes.Reclaimable += *vol.Size
		}
	}
	for _, n := range v.Networks {
		if n.Containers == 0 && !n.Builtin {
			u.Networks.Unused++
		}
	}
	return u
}

// Те же безопасные значения по умолчанию, что на сервере. Действия над
// примером не меняют политику плагина или данные рабочего подключения.
func (e *example) clean(q Query) Reply {
	if q.Target == "volumes" || slices.Contains(q.Targets, "volumes") || q.AllImages {
		return Reply{Error: "dockerForbidden"}
	}
	if q.Kind == "remove" {
		if e.remove(q.Target, q.ID).Removed == 0 {
			return Reply{Error: "dockerConflict"}
		}
		return Reply{}
	}
	report := make(map[string]reclaimed)
	for _, key := range targets {
		if slices.Contains(q.Targets, key) {
			report[key] = e.remove(key, "")
		}
	}
	return Reply{Report: report}
}

// При уборке порядок важен. Удалённый остановленный контейнер больше
// не удерживает сеть и образ в последующих шагах той же операции.
func (e *example) remove(target, id string) reclaimed {
	v := e.snapshot()
	var result reclaimed
	count := func(size int64) bool {
		result.Removed++
		result.Freed += size
		return true
	}
	switch target {
	case "containers":
		e.Containers = slices.DeleteFunc(e.Containers, func(c container) bool {
			return (id == "" || id == c.ID) && c.State == "exited" && count(8*mib)
		})
	case "images":
		e.Images = slices.DeleteFunc(e.Images, func(im image) bool {
			busy := slices.ContainsFunc(v.Images, func(i image) bool {
				return i.ID == im.ID && i.InUse
			})
			return !busy && (id == im.ID || id == "" && im.Dangling) && count(im.Size)
		})
	case "networks":
		e.Networks = slices.DeleteFunc(e.Networks, func(n network) bool {
			busy := slices.ContainsFunc(v.Networks, func(i network) bool {
				return i.ID == n.ID && i.Containers > 0
			})
			return !busy && !n.Builtin && (id == "" || id == n.ID) && count(0)
		})
	case "buildCache":
		if e.cache > 0 {
			result.Removed, result.Freed, e.cache = 7, e.cache, 0
		}
	}
	return result
}
