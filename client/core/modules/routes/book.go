package routes

import (
	"net/url"
	"slices"
	"strings"
)

type Step struct {
	ID          string    `json:"id"`
	Key         string    `json:"key"`
	Origin      string    `json:"origin"`
	Scope       string    `json:"scope"`
	Label       string    `json:"label"`
	Description string    `json:"description"`
	Kind        string    `json:"kind"`
	Command     string    `json:"command"`
	Browser     bool      `json:"browser"`
	Filesystem  string    `json:"filesystem"`
	Point       []float64 `json:"point"`
}

type Transition struct {
	Source  string   `json:"source"`
	Target  string   `json:"target"`
	Channel string   `json:"channel"`
	Outcome string   `json:"outcome"`
	Action  string   `json:"action"`
	Reset   []string `json:"reset"`
}

type Loop struct {
	Lead   string `json:"lead"`
	Worker string `json:"worker"`
}

type Route struct {
	ID          string       `json:"id"`
	Title       string       `json:"title"`
	Entry       string       `json:"entry"`
	Nodes       []Step       `json:"nodes"`
	Edges       [][]string   `json:"edges"`
	Transitions []Transition `json:"transitions"`
	Loop        *Loop        `json:"loop,omitempty"`
}

type Source struct {
	Mode     string `json:"mode"`
	Revision int64  `json:"revision"`
}

type Draft struct {
	ID       string `json:"id"`
	Revision int64  `json:"revision"`
	Base     string `json:"baseCatalogHash"`
	Source   int64  `json:"baseSourceRevision"`
}

type Issue struct {
	Severity string `json:"severity"`
	Message  string `json:"message"`
	Route    string `json:"routeId"`
	Node     string `json:"nodeId"`
	Path     string `json:"path"`
}

type Change struct {
	ID           string   `json:"id"`
	Title        string   `json:"title"`
	Kind         string   `json:"kind"`
	Added        []string `json:"added"`
	Removed      []string `json:"removed"`
	Instructions bool     `json:"instructions"`
	Transitions  bool     `json:"transitions"`
}

type Command struct {
	ID    string `json:"id"`
	Label string `json:"label"`
}

type Book struct {
	Profile      string    `json:"profile"`
	Current      string    `json:"currentCatalogHash"`
	Capabilities string    `json:"capabilitiesHash"`
	Source       Source    `json:"source"`
	Latest       *Draft    `json:"latest"`
	Draft        *Draft    `json:"draft"`
	Changes      []Change  `json:"changes"`
	Issues       []Issue   `json:"issues"`
	Commands     []Command `json:"commands"`
	Rows         []Route   `json:"rows"`
	Review       *Review   `json:"review,omitempty"`
	Legacy       bool      `json:"legacy,omitempty"`
}

type Environment struct {
	Workspace string `json:"workspace"`
	Stand     string `json:"stand"`
}

// Собственная последовательность этапов не заменяет их исходы. Черновик
// может не иметь входа и содержать переходы к ещё отсутствующим целям.
func (r Route) valid() bool {
	if !entityID.MatchString(r.ID) || r.Nodes == nil || r.Edges == nil || r.Transitions == nil {
		return false
	}
	known := map[string]bool{}
	for _, step := range r.Nodes {
		if step.ID == "" || known[step.ID] || len(step.Point) != 2 ||
			!slices.Contains([]string{"agent", "code", "human"}, step.Kind) {
			return false
		}
		known[step.ID] = true
	}
	for _, edge := range r.Edges {
		if len(edge) != 5 || !known[edge[0]] || !known[edge[1]] {
			return false
		}
	}
	return r.Entry == "" || known[r.Entry]
}

// Связываем ответ с запрошенным документом, включая вариант без current.
// Сетевая ошибка, неизвестный формат и смена источника не дают права на запись.
func (b Book) matches(q Query) bool {
	if b.Profile != q.Profile || b.Rows == nil || b.Current != "" && !digest.MatchString(b.Current) ||
		q.Catalog != "" && b.Current != q.Catalog ||
		b.Source.Mode != "editor" && b.Source.Mode != "profile-script" ||
		b.Source.Revision < 0 || (b.Draft == nil) != (q.Draft == "") {
		return false
	}
	if b.Draft != nil && (b.Draft.ID != q.Draft || b.Draft.Revision < 1) ||
		b.Latest != nil && (!uuid.MatchString(b.Latest.ID) || b.Latest.Revision < 1) {
		return false
	}
	unique := map[string]bool{}
	for _, row := range b.Rows {
		if unique[row.ID] || !row.valid() {
			return false
		}
		unique[row.ID] = true
	}
	return b.Draft != nil || b.Current != "" || len(b.Rows) == 0
}

// Для задач загружаем ровно тот опубликованный каталог, который вернула
// форма запуска. Открывать вместо него последний черновик нельзя.
func (c client) readBook() (*Book, Reply) {
	path := c.base() + "/editor/map"
	if c.Draft != "" {
		path += "?draftId=" + c.Draft
	} else if c.Catalog != "" {
		path += "?catalogHash=" + c.Catalog
	}
	var book Book
	reply := c.request(path, nil, &book)
	if reply.Error != "" {
		return nil, reply
	}
	if !book.matches(c.Query) {
		return nil, Reply{Error: "invalid"}
	}
	book.Review = nil
	book.Legacy = false
	return &book, Reply{}
}

// Только задача определяет динамическую среду. Отсутствие сведений
// не разрешает угадывать команду подготовки или владельца стенда.
func (c client) environment() (*Environment, Reply) {
	path := c.base() + "/environment"
	id := ""
	if c.Task != nil {
		id = c.Task.ID
		path += "?task=" + url.QueryEscape(id)
	}
	var response struct {
		Profile     string
		Task        string
		Environment *Environment
	}
	reply := c.request(path, nil, &response)
	if reply.Error != "" {
		return nil, reply
	}
	env := response.Environment
	if response.Profile != c.Profile || response.Task != id ||
		env != nil && (!slices.Contains([]string{"shared", "isolated"}, env.Workspace) ||
			!slices.Contains([]string{"none", "task", "services"}, env.Stand) ||
			env.Stand == "task" && id != "" || env.Stand == "none" && env.Workspace == "shared") {
		return nil, Reply{Error: "invalid"}
	}
	return env, Reply{}
}

// Ошибка сведений об окружении не прячет опубликованную схему.
// При запуске сервер проверяет профиль, а клиент сверяет среду повторно.
func (c client) list() Reply {
	if c.Task != nil && c.Catalog == "" {
		return Reply{Error: "invalid"}
	}
	book, reply := c.readBook()
	if reply.Error == "routeOldServer" && c.Draft == "" && c.Task == nil {
		return c.legacy()
	}
	if reply.Error != "" {
		return reply
	}

	reply.Book = book
	if book.Draft != nil {
		check := c.validate(book)
		if check.Error != "" {
			reply.Message = check.Message
			reply.Result = check.Error
		}
	}
	if book.Current != "" {
		env, result := c.environment()
		reply.Environment = env
		if result.Error != "" && c.Task != nil {
			return result
		}
	}
	return reply
}

// Значение команды остаётся идентификатором профиля. Указанная человеком
// команда и содержимое полей трекера не преобразуются в командную строку.
func (b Book) containsCommand(route, command string) bool {
	for _, row := range b.Rows {
		if row.ID != route {
			continue
		}
		for _, step := range row.Nodes {
			if step.Kind == "code" && step.Command == command && strings.TrimSpace(command) != "" {
				return slices.ContainsFunc(b.Commands, func(item Command) bool {
					return item.ID == command
				})
			}
		}
	}
	return false
}
