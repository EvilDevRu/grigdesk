package docker

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"sync"
	"time"

	"grigdesk.local/tools/client/core/platform/terminal"
)

//go:embed sample.json
var fixture []byte

const mib = 1 << 20

type service struct {
	Project, Name, Image  string
	Port, Target, Minutes int
	CPU                   float64
	Memory                int64
}

type example struct {
	sync.Mutex
	inventory
	anchor time.Time
	cache  int64
	info   map[string]service
	CPU    []float64
	Memory []int64
	Logs   []struct {
		Ago  int
		Text string
	}
	Services []service
}

var sample = newExample()

// Рабочая копия примера существует только в памяти. Даже при отключении
// сети настоящий список никогда не заполняется этими данными.
func newExample() *example {
	e := &example{
		info:  map[string]service{},
		cache: 724 * mib,
	}
	if err := json.Unmarshal(fixture, e); err != nil {
		panic(err)
	}
	for i, s := range e.Services {
		c := container{
			ID:    fmt.Sprintf("%012x", 0xa71000000001+i),
			Name:  s.Name,
			Image: s.Image,
			State: "running",
			Compose: &compose{
				Project: s.Project,
				Service: strings.TrimPrefix(s.Name, s.Project+"-"),
			},
			Networks: []string{s.Project + "_default"},
			Ports:    []portMapping{},
			Mounts:   []mount{},
		}
		if s.Minutes == 0 {
			c.State = "exited"
		} else {
			c.Status = fmt.Sprintf("Up %dm", s.Minutes)
		}
		if s.Port != 0 {
			c.Ports = append(c.Ports, portMapping{s.Port, s.Target, "tcp", []string{"127.0.0.1"}})
		}
		if i%2 == 0 {
			name := s.Name + "_data"
			size := int64(i+1) * 32 * mib
			e.Volumes = append(e.Volumes, volume{
				Name:    name,
				Driver:  "local",
				Size:    &size,
				Compose: s.Project,
			})
			c.Mounts = append(c.Mounts, mount{name, "volume", "/data", true})
		}
		e.Containers = append(e.Containers, c)
		e.info[c.ID] = s
		e.addImage(s.Image)
	}
	for _, tag := range []string{
		"atlas/api:rc", "atlas/api:main", "atlas/worker:rc", "north/web:dev", "north/worker:dev",
		"redis:6", "postgres:15", "nginx:stable", "busybox:1", "alpine:3", "golang:1.24", "node:22",
		"node:24", "python:3.13", "", "",
	} {
		e.addImage(tag)
	}
	for _, name := range []string{"north_build", "atlas_old"} {
		size := int64(96 * mib)
		e.Volumes = append(e.Volumes, volume{
			Name:   name,
			Driver: "local",
			Size:   &size,
		})
	}
	nets := []string{"atlas_default", "north_default", "monitoring_default", "bridge", "host", "none"}
	for i, name := range nets {
		n := network{
			ID:      fmt.Sprintf("%012x", 0xb71000000001+i),
			Name:    name,
			Driver:  "bridge",
			Builtin: i >= 3,
		}
		if i <= 3 {
			n.Subnets = []string{fmt.Sprintf("172.%d.0.0/16", 18+i)}
		} else {
			n.Driver = name
		}
		e.Networks = append(e.Networks, n)
	}
	return e
}

// Безымянные образы нужны для сценария очистки. У каждого собственный
// идентификатор даже при совпадающем наборе пустых тегов.
func (e *example) addImage(tag string) {
	i := len(e.Images)
	item := image{
		ID:       fmt.Sprintf("sha256:%012x", 0xc71000000001+i),
		Size:     int64(347-i*12) * mib,
		Tags:     []string{},
		Dangling: tag == "",
	}
	if tag != "" {
		item.Tags = append(item.Tags, tag)
	}
	e.Images = append(e.Images, item)
}

// Пересчитываем ссылки после удаления. Возвращаем отдельные срезы,
// чтобы сериализация не зависела от следующего действия в соседнем потоке.
func (e *example) snapshot() *inventory {
	v := &inventory{
		slices.Clone(e.Containers), slices.Clone(e.Images), slices.Clone(e.Volumes), slices.Clone(e.Networks),
	}
	for _, c := range v.Containers {
		for j := range v.Images {
			im := &v.Images[j]
			if slices.Contains(im.Tags, c.Image) {
				im.InUse = true
				im.UsedBy = append(im.UsedBy, c.Name)
			}
		}
		for j := range v.Volumes {
			vol := &v.Volumes[j]
			if slices.ContainsFunc(c.Mounts, func(m mount) bool {
				return m.Name == vol.Name
			}) {
				vol.InUse = true
				vol.UsedBy = append(vol.UsedBy, c.Name)
			}
		}
		for j := range v.Networks {
			if slices.Contains(c.Networks, v.Networks[j].Name) {
				v.Networks[j].Containers++
			}
		}
	}
	return v
}

// Время примера общее для журнала и статистики. При новом открытии
// спустя две минуты снова доступен полный интервал примеров.
func (e *example) handle(q Query) Reply {
	e.Lock()
	defer e.Unlock()
	switch q.Kind {
	case "list":
		if time.Since(e.anchor) >= 2*time.Minute {
			e.anchor = time.Now().Truncate(3 * time.Second)
		}
		return Reply{
			Inventory: e.snapshot(),
			Settings: &settings{
				AllowExec: true,
				Interval:  3,
			},
		}
	case "usage":
		return Reply{Usage: e.usage()}
	case "inspect":
		for i, c := range e.Containers {
			if c.ID == q.ID {
				elapsed := time.Duration(e.info[c.ID].Minutes) * time.Minute
				net := slices.IndexFunc(e.Networks, func(n network) bool {
					return n.Name == c.Networks[0]
				})
				link := networkLink{
					Name:    c.Networks[0],
					IP:      fmt.Sprintf("172.%d.0.%d", 18+net, i+2),
					Gateway: fmt.Sprintf("172.%d.0.1", 18+net),
				}
				return Reply{Inspect: &inspection{
					ID:            c.ID,
					User:          "app",
					RestartPolicy: "unless-stopped",
					CreatedAt:     e.anchor.Add(-24 * time.Hour).Format(time.RFC3339),
					StartedAt:     e.anchor.Add(-elapsed).Format(time.RFC3339),
					Mounts:        c.Mounts,
					Networks:      []networkLink{link},
				}}
			}
		}
	case "action":
		var reply Reply
		for i := range e.Containers {
			c := &e.Containers[i]
			group := q.Target == "projects"
			if group && (c.Compose == nil || c.Compose.Project != q.ID) || !group && c.ID != q.ID {
				continue
			}
			switch q.Action {
			case "pause":
				c.State, c.Status = "paused", ""
			case "kill", "stop":
				c.State, c.Status = "exited", ""
			default:
				c.State, c.Status = "running", "Up 1m"
			}
			if !group {
				return Reply{}
			}
			reply.Results = append(reply.Results, outcome{
				ID:   c.ID,
				Name: c.Name,
				OK:   true,
			})
		}
		if len(reply.Results) > 0 {
			return reply
		}
	case "remove", "prune":
		return e.clean(q)
	}
	return Reply{Error: "expired"}
}

// У контейнера нет постоянной сессии. Даже повторное открытие того же
// имени создаёт пустую консоль, если контейнер ещё работает.
func (e *example) attach(id string) terminal.Stream {
	e.Lock()
	defer e.Unlock()
	for _, c := range e.Containers {
		if c.ID == id && c.State == "running" {
			term := terminal.NewConsole("app", c.Name, c.Image)
			return term.Attach(term.Finish)
		}
	}
	return nil
}
