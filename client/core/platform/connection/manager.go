package connection

import (
	"context"
	"crypto/sha256"
	"crypto/tls"
	"fmt"
	"net"
	"path/filepath"
	"slices"
	"strconv"
	"sync"
	"time"

	"grigdesk.local/tools/client/core/platform/transport"
)

const (
	here          = 1
	directTimeout = 12 * time.Second
)

type Query struct {
	Kind   string
	Target int
	Text   string
}

type computer struct {
	ID         int    `json:"id"`
	Name       string `json:"name"`
	Address    string `json:"address"`
	RelayOnly  bool   `json:"relayOnly,omitempty"`
	StorageKey string `json:"storageKey,omitempty"`
}

type Reply struct {
	HiddenLocal bool       `json:"hiddenLocal,omitempty"`
	OwnsServer  bool       `json:"ownsServer,omitempty"`
	Computers   []computer `json:"computers,omitempty"`
	Target      int        `json:"target,omitempty"`
	Port        int        `json:"port,omitempty"`
	Waiting     bool       `json:"waiting,omitempty"`
	Preview     string     `json:"preview,omitempty"`
	Direct      []string   `json:"direct,omitempty"`
	Relay       string     `json:"relay,omitempty"`
	Computer    string     `json:"computer,omitempty"`
	Error       string     `json:"error,omitempty"`
}

type installation struct {
	serviceWait time.Duration
	port        int
	failure     string
	start       func(context.Context) (*Child, string)
}

type manager struct {
	dir      string
	explicit int
	vault    func(string) (string, bool)
	discover func() installation
	check    func(context.Context, int) string

	local        installation
	saved        profiles
	numbers      map[string]int
	manualChoice bool
	current      int
	activePort   int
	remote       *transport.Remote
	cert         tls.Certificate
	pending      pairing
	expires      time.Time
	deadline     time.Time
	child        *Child
	loaded       bool
}

var localStartTimeout = 30 * time.Second

var shared struct {
	sync.Mutex
	client *manager
}

// Timeout оставляет время на HTTP и установление маршрута через VPS.
// Привязка открывает два канала, для Pair и подтверждающего Check.
func Timeout(q Query) time.Duration {
	switch q.Kind {
	case "ping", "wait":
		return 5 * time.Second
	case "connect", "recover":
		if q.Target == here {
			return directTimeout
		}
		return directTimeout + transport.RoutedDialTimeout
	case "pair":
		return directTimeout + 2*transport.RoutedDialTimeout
	default:
		return directTimeout
	}
}

// Configure привязывает приложение к путям и хранилищу самой ОС.
// Команды QML не могут назначить исполняемый файл или путь к секрету.
func Configure(dir string, port int, vault func(string) (string, bool)) {
	shared.Lock()
	defer shared.Unlock()
	transport.Select(nil)
	shared.client = &manager{
		dir:      dir,
		explicit: port,
		vault:    vault,
		discover: detectLocal,
		check:    transport.CheckLocal,
	}
	shared.client.selectPreview()
}

// Handle сериализует проверку, привязку и публикацию выбора. Остальные
// модули продолжают работать через последний подтверждённый транспорт.
func Handle(ctx context.Context, _ int, q Query) Reply {
	shared.Lock()
	defer shared.Unlock()
	if shared.client == nil || !filepath.IsAbs(shared.client.dir) {
		return Reply{Error: "profilesUnavailable"}
	}
	previous := shared.client.activePort
	reply := shared.client.request(ctx, q)
	if previous != shared.client.activePort {
		shared.client.selectPreview()
	}
	reply.OwnsServer = shared.client.child != nil
	return reply
}

// В обычном режиме только connect может инициировать запуск службы.
// Фоновое восстановление проверяет прежнюю машину и не меняет выбор.
func (m *manager) request(ctx context.Context, q Query) Reply {
	if q.Kind == "discover" {
		return m.load()
	}
	if !m.loaded {
		return Reply{Error: "profilesUnavailable"}
	}

	switch q.Kind {
	case "connect", "recover":
		m.deadline = time.Time{}
		if q.Target == here {
			return m.openLocal(ctx, q.Kind == "connect")
		}
		if i := m.index(q.Target); i >= 0 {
			return m.openRemote(ctx, m.saved.Remotes[i], pairing{})
		}
	case "disconnect", "remove":
		return m.leave(q)
	case "wait":
		if !m.deadline.IsZero() {
			return m.openLocal(ctx, false)
		}
	case "ping":
		return m.ping(ctx)
	case "preview":
		pending, failure := decodePairing(q.Text)
		m.pending = pending
		if failure != "" {
			return Reply{Error: failure}
		}
		m.expires = time.Now().Add(10 * time.Minute)
		if !pending.expires.IsZero() && pending.expires.Before(m.expires) {
			m.expires = pending.expires
		}
		reply := Reply{Preview: pending.server.Address(), Computer: pending.name}
		if routes := pending.routes; routes != nil {
			if routes.Relay != nil {
				reply.Relay = routes.Relay.String()
			}
			for _, addr := range routes.Direct {
				reply.Direct = append(reply.Direct, addr.String())
			}
		}
		return reply
	case "cancel":
		m.pending = pairing{}
		return Reply{}
	case "pair":
		pending := m.pending
		m.pending = pairing{}
		if pending.code == "" || !time.Now().Before(m.expires) {
			return Reply{Error: "pairExpired"}
		}
		return m.openRemote(ctx, profile{Server: pending.server}, pending)
	}
	return Reply{Error: "invalid"}
}

// Выбор человека сохраняет приоритет даже при отсутствии сети. Наличие
// установки выясняем без запуска и опроса произвольного порта на компьютере.
func (m *manager) load() Reply {
	m.loaded = false
	m.pending = pairing{}
	m.deadline = time.Time{}
	saved, err := readProfiles(m.dir)
	if err != nil {
		return Reply{Error: "profilesUnavailable"}
	}
	m.saved = saved
	m.manualChoice = false
	m.loaded = true
	m.local = m.detect()

	target := 0
	if m.explicit == 0 && saved.Selected == disconnected {
		return m.snapshot(0, 0)
	}
	if m.explicit == 0 && saved.Selected != "" && saved.Selected != localID {
		target = m.number(saved.Selected)
	} else if m.local.port != 0 || m.local.failure != "" || saved.Selected == localID {
		target = here
	}
	return m.snapshot(target, 0)
}

// Номер транспорта живёт до конца процесса. После удаления записи её
// номер нельзя отдать соседней машине даже для запоздалого запроса.
func (m *manager) number(pin string) int {
	if m.numbers == nil {
		m.numbers = make(map[string]int)
	}
	if m.numbers[pin] == 0 {
		m.numbers[pin] = -len(m.numbers) - 1
	}
	return m.numbers[pin]
}

func (m *manager) index(id int) int {
	return slices.IndexFunc(m.saved.Remotes, func(entry profile) bool {
		return m.number(entry.Pin) == id
	})
}

// Удаление касается только списка этого клиента. До успешной записи
// не меняем транспорт, а чужой профиль удаляем без разрыва текущей связи.
func (m *manager) leave(q Query) Reply {
	saved := m.saved
	selected := localID
	if i := m.index(q.Target); i >= 0 {
		selected = saved.Remotes[i].Pin
		if q.Kind == "remove" {
			saved.Remotes = slices.Delete(slices.Clone(saved.Remotes), i, i+1)
		}
	} else if q.Target != here {
		return Reply{Error: "invalid"}
	} else if q.Kind == "remove" {
		saved.HiddenLocal = true
	}

	leaving := m.current == q.Target || m.current == 0
	if q.Kind == "disconnect" && !leaving {
		return Reply{Error: "invalid"}
	}
	if leaving || saved.Selected == selected {
		saved.Selected = disconnected
	}
	if err := saveProfiles(m.dir, saved); err != nil {
		return Reply{Error: "profilesUnavailable"}
	}

	if q.Kind == "remove" {
		m.removePreview(q.Target)
	}
	m.saved = saved
	if leaving {
		m.manualChoice = true
		m.deadline = time.Time{}
		m.pending = pairing{}
		m.current = 0
		m.activePort = 0
		m.remote = nil
		transport.Select(nil)
	}
	return m.snapshot(m.current, m.activePort)
}

// Для ручного повтора заново читаем описание. При открытии через ctl
// можно поднять только сервер, зарегистрированный на запрошенном порту.
func (m *manager) detect() installation {
	local := m.discover()
	if m.explicit != 0 && local.port != m.explicit {
		return installation{port: m.explicit}
	}
	return local
}

// Идентификаторы меню не являются адресами. Номер для запросов разделов
// появляется только в ответе на успешное подключение.
func (m *manager) snapshot(target, port int) Reply {
	reply := Reply{Target: target, Port: port}
	hasLocal := m.local.port != 0 || m.local.failure != "" || m.saved.Selected == localID
	reply.HiddenLocal = hasLocal && m.saved.HiddenLocal && target != here && m.current != here
	if hasLocal && !reply.HiddenLocal {
		var address string
		if m.local.port > 0 {
			address = net.JoinHostPort("127.0.0.1", strconv.Itoa(m.local.port))
		}
		reply.Computers = append(reply.Computers, computer{ID: here, Address: address})
	}
	for _, entry := range m.saved.Remotes {
		id := m.number(entry.Pin)
		// Номер профиля действует в процессе. Для локальных черновиков нужен
		// стабильный ключ машины без передачи самого отпечатка в окно.
		reply.Computers = append(reply.Computers, computer{
			ID:         id,
			Name:       entry.Name,
			Address:    entry.Address(),
			RelayOnly:  id == port && transport.Host(id) == "",
			StorageKey: entry.storageKey(),
		})
	}
	return reply
}

func (p profile) storageKey() string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(p.Pin)))
}

// Одна попытка может запросить запуск ровно один раз. До готовности сервера
// короткие проверки оставляют интерфейс отзывчивым и не удерживают поток Qt.
func (m *manager) openLocal(ctx context.Context, start bool) Reply {
	if start {
		m.local = m.detect()
	}
	if m.local.failure != "" {
		return Reply{Error: m.local.failure}
	}
	if m.local.port == 0 {
		return Reply{Error: "installationMissing"}
	}

	if start {
		delay := localStartTimeout
		if m.local.serviceWait > 0 {
			delay = m.local.serviceWait
		}
		m.deadline = time.Now().Add(delay)
	}
	if !m.deadline.IsZero() {
		var cancel context.CancelFunc
		ctx, cancel = context.WithDeadline(ctx, m.deadline)
		defer cancel()
	}
	failure := m.check(ctx, m.local.port)
	if failure == "" {
		m.deadline = time.Time{}
		return m.commit(here, profile{}, nil)
	}
	if start && failure == "refused" && m.local.start != nil {
		if reason := m.startLocal(ctx, m.local); reason != "" {
			m.deadline = time.Time{}
			return Reply{Error: reason}
		}
		return Reply{Waiting: true}
	}

	// Службу телефона запускает Activity. Первая проверка может застать
	// подготовку среды, поэтому она ждёт по тому же правилу, что и повтор.
	mayWait := !start || m.local.serviceWait > 0
	if mayWait && !m.deadline.IsZero() && (failure == "refused" || failure == "offline" || failure == "access") {
		if time.Now().Before(m.deadline) {
			return Reply{Waiting: true}
		}
		if failure != "access" {
			failure = "startTimeout"
		}
	}
	m.deadline = time.Time{}
	return Reply{Error: reason(failure)}
}

// Под shared.Lock регистрируем только процесс, запущенный окном.
// Повтор в момент выхода отдаёт решение о следующем запуске наблюдателю.
func (m *manager) startLocal(ctx context.Context, local installation) string {
	if m.child != nil {
		return ""
	}
	child, failure := local.start(ctx)
	if child != nil {
		child.port = local.port
		m.child = child
		go m.watchChild(child)
	}
	return failure
}

// Старое поколение уже закрыло канал и освободило блокировку установки.
// У рестарта свой срок и снимок установки, независимые от выбора машины в окне.
func (m *manager) watchChild(child *Child) {
	<-child.done
	shared.Lock()
	defer shared.Unlock()

	m.child = nil
	if child.closing || child.code != 75 || shared.client != m {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), localStartTimeout)
	defer cancel()
	local := m.detect()
	if local.failure == "" && local.start != nil && m.check(ctx, local.port) == "refused" {
		m.startLocal(ctx, local)
	}
}

func reason(failure string) string {
	if failure == "refused" {
		return "offline"
	}
	return failure
}

// Для нового компьютера сначала расходуем подтверждённый код, затем
// проверяем доступ нового TLS-соединения. На отказе прежний профиль остаётся активным.
func (m *manager) openRemote(ctx context.Context, next profile, pending pairing) Reply {
	cert, failure := m.identity(pending.code != "")
	if failure != "" {
		return Reply{Error: failure}
	}
	routes := pending.routes
	if next.Routes != "" {
		var err error
		routes, err = next.routes(cert)
		if err != nil {
			return Reply{Error: "profilesUnavailable"}
		}
	} else if routes != nil {
		if err := next.seal(cert, routes); err != nil {
			return Reply{Error: "keyringUnavailable"}
		}
	}
	if routes == nil || routes.Relay == nil {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, directTimeout)
		defer cancel()
	}

	id := m.number(next.Pin)
	remote := transport.NewRoutedRemote(id, next.Server, cert, routes)
	if remote == nil {
		return Reply{Error: "invalidPairing"}
	}
	if pending.code != "" {
		// Разблокировка хранилища ОС может потребовать времени.
		// Просроченный за это время код нельзя отправлять в сеть.
		if !time.Now().Before(m.expires) {
			return Reply{Error: "pairExpired"}
		}
		if failure := remote.Pair(ctx, pending.code); failure != "" {
			return Reply{Error: failure}
		}
	}
	name, failure := remote.Check(ctx)
	if failure != "" {
		return Reply{Error: failure}
	}
	next.Name = name
	return m.commit(id, next, remote)
}

// Обновляем профиль и указатель выбора одной записью. Явный --local действует
// только для этого запуска и сам по себе не перезаписывает выбор человека.
func (m *manager) commit(id int, next profile, remote *transport.Remote) Reply {
	saved := m.saved
	saved.Selected = localID
	port := m.local.port
	remember := m.explicit == 0 || m.current < 0 || m.manualChoice
	change := remember && m.saved.Selected != "" && saved.Selected != m.saved.Selected
	if remote != nil {
		port = id
		saved.Selected = next.Pin
		i := m.index(id)
		change = saved.Selected != m.saved.Selected || i < 0 || saved.Remotes[i] != next
		saved.Remotes = slices.Clone(saved.Remotes)
		if i < 0 {
			saved.Remotes = append(saved.Remotes, next)
		} else {
			saved.Remotes[i] = next
		}
	} else if change {
		saved.HiddenLocal = false
	}
	if change {
		if err := saveProfiles(m.dir, saved); err != nil {
			return Reply{Error: "profilesUnavailable"}
		}
		m.saved = saved
	}

	m.current = id
	m.activePort = port
	m.remote = remote
	transport.Select(remote)
	return m.snapshot(id, port)
}

// При потере связи проверяем только действующую сессию. Заново открыть
// рабочую область или сменить сервер по результату опроса нельзя.
func (m *manager) ping(ctx context.Context) Reply {
	if m.current == here {
		return Reply{Error: reason(m.check(ctx, m.activePort))}
	}
	if m.remote != nil {
		_, failure := m.remote.Check(ctx)
		return Reply{Error: failure}
	}
	return Reply{Error: "invalid"}
}
