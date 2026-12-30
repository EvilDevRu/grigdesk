package ssh

import (
	"fmt"
	"slices"
	"sync"
	"time"

	"grigdesk.local/tools/client/core/platform/terminal"
)

// Пример живёт только в памяти автономного клиента. Профили, решения
// и вывод никогда не переходят в рабочее подключение или на диск.
type example struct {
	sync.Mutex
	Directory
	serial  int
	trusted map[string]bool
	shells  map[string]*terminal.Console
}

var sample = newExample()

// Отдельные записи показывают новый и изменившийся ключ. Вводить
// настоящий пароль в автономном режиме не требуется.
func newExample() *example {
	e := &example{
		Directory: Directory{
			Profiles: []Profile{
				{"api", Target{"atlas", "API", "prod", "api.atlas.test", 22, "deploy"}},
				{"stage", Target{"atlas", "API", "stage", "stage.atlas.test", 22, "dev"}},
				{"jobs", Target{"atlas", "Workers", "prod", "jobs.atlas.test", 22, "ops"}},
				{"catalog", Target{"north", "Catalog", "dev", "dev.north.test", 2222, "dev"}},
				{"edge", Target{"harbor", "Gateway", "prod", "edge.harbor.test", 22, "admin"}},
			},
			Sessions: []Session{},
		},
		trusted: map[string]bool{"api.atlas.test:22": true, "jobs.atlas.test:22": true},
		shells:  make(map[string]*terminal.Console),
	}
	e.open(e.Profiles[0])
	e.open(e.Profiles[3])
	return e
}

// Тестовый ключ привязан к адресу и порту. Смену ключа можно проверить
// на шлюзе, первое доверие — на стенде или созданном вручную профиле.
func (e *example) probe(p Profile) Check {
	key := HostKey{p.Host, p.Port, "ssh-ed25519", "SHA256:j3LMWI8yRpdXNp2eQGmZuqK5v5S7IL+0fPSNY8hTh+8"}
	if e.trusted[fmt.Sprintf("%s:%d", p.Host, p.Port)] {
		return Check{Status: "trusted", Decision: "accepted", Current: key}
	}
	challenge := "demo-" + p.ID
	if p.Host == "edge.harbor.test" {
		old := key
		old.Fingerprint = "SHA256:WkQgSULx4c0PpTXGfOV/v1bRVGCZ09M/8rwpW7BoQKc"
		return Check{"changed", "replace_required", challenge, &old, key}
	}
	return Check{"unknown", "trust_required", challenge, nil, key}
}

func (e *example) nextID() string {
	e.serial++
	return fmt.Sprintf("demo-%d", e.serial)
}

// Пример создаёт отдельную консоль даже при нескольких входах
// на один сервер. Выход из одной консоли не меняет остальные.
func (e *example) open(p Profile) Reply {
	s := Session{
		ID:          e.nextID(),
		Connection:  p.ID,
		Target:      p.Target,
		Allowed:     new(bool),
		AutoApprove: new(bool),
		Generation:  1,
		Opened:      time.Now().UTC(),
	}
	e.Sessions = append(e.Sessions, s)
	e.shells[s.ID] = terminal.NewConsole(p.User, p.Host, p.Label)
	return Reply{Session: &s}
}

// Удаление профиля завершает все его сессии, явный выход — ровно одну.
// Закрытие имитации будит читателей перед удалением сессии из списка.
func (e *example) close(id, connection string) {
	e.Sessions = slices.DeleteFunc(e.Sessions, func(s Session) bool {
		if s.ID != id && s.Connection != connection {
			return false
		}
		e.shells[s.ID].Finish()
		delete(e.shells, s.ID)
		return true
	})
}

// В примере действуют те же ограничения на уникальность и адресацию.
// Возвращаем копии срезов, их сериализация может идти в другом потоке.
func (e *example) handle(q Query) Reply {
	e.Lock()
	defer e.Unlock()
	p := q.Profile
	switch q.Kind {
	case "list":
		return Reply{Directory: &Directory{slices.Clone(e.Profiles), slices.Clone(e.Sessions)}}
	case "grant", "revoke", "approval":
		for i, session := range e.Sessions {
			if session.ID == q.ID {
				if q.Kind == "approval" && (q.AutoApprove == nil || !*session.Allowed ||
					session.Generation != q.Generation) {
					return Reply{Error: "expired"}
				}

				allowed := q.Kind != "revoke"
				automatic := q.Kind == "approval" && *q.AutoApprove
				if *session.Allowed == allowed && *session.AutoApprove == automatic {
					return Reply{Session: &session}
				}

				// У предыдущего снимка остаются собственные значения обоих флагов.
				session.Allowed = &allowed
				session.AutoApprove = &automatic
				session.Generation++
				e.Sessions[i] = session

				return Reply{Session: &session}
			}
		}

		return Reply{Error: "expired"}
	case "save":
		for _, other := range e.Profiles {
			if p.ID != other.ID && p.Project == other.Project && p.Label == other.Label && p.Role == other.Role {
				return Reply{Error: "sshConflict"}
			}
		}
		if p.ID == "" {
			p.ID = e.nextID()
			e.Profiles = append(e.Profiles, p)
		} else {
			i := slices.IndexFunc(e.Profiles, func(other Profile) bool {
				return other.ID == p.ID
			})
			if i < 0 {
				return Reply{Error: "expired"}
			}
			e.Profiles[i] = p
		}
		return Reply{Profile: &p}
	case "close":
		if e.shells[q.ID] == nil {
			return Reply{Error: "expired"}
		}
		e.close(q.ID, "")
		return Reply{}
	}
	if !slices.Contains(e.Profiles, p) {
		return Reply{Error: "sshProfileChanged"}
	}
	current := e.probe(p)
	switch q.Kind {
	case "probe":
		return Reply{Check: &current}
	case "trust", "replace":
		if current.Challenge == q.Check.Challenge && current.Current == q.Check.Current {
			e.trusted[fmt.Sprintf("%s:%d", p.Host, p.Port)] = true
			current = e.probe(p)
			return Reply{Check: &current}
		}
	case "open":
		if current.Status == "trusted" {
			return e.open(p)
		}
	case "remove":
		e.close("", p.ID)
		i := slices.Index(e.Profiles, p)
		e.Profiles = slices.Delete(e.Profiles, i, i+1)
		return Reply{}
	}
	return Reply{Error: "expired"}
}

// Каждый зритель читает свой участок общего журнала. Переключение панелей
// не закрывает консоль и не сбрасывает строку на сервере примера.
func (e *example) attach(id string) terminal.Stream {
	e.Lock()
	defer e.Unlock()
	c := e.shells[id]
	if c == nil {
		return nil
	}
	return c.Attach(func() {
		e.Lock()
		defer e.Unlock()
		e.close(id, "")
	})
}
