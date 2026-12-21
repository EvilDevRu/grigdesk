// Package projects обслуживает каталог, паспорт и связи проекта в Qt.
// Локальный сервер сам определяет доступность путей и возможность записи.
package projects

import (
	"context"
	"encoding/json"
	"regexp"
	"strings"
	"time"
	"unicode/utf16"

	"grigdesk.local/tools/client/core/catalog"
	"grigdesk.local/tools/client/core/platform/transport"
)

type Query struct {
	Kind      string
	Project   string
	Revision  *int
	Passport  *passport
	Repos     []ref
	Confirmed bool
	Edit      *edit
}

type Reply struct {
	Data  any    `json:"data,omitempty"`
	Error string `json:"error,omitempty"`
}

type object = map[string]any

type ref struct {
	Key string `json:"key"`
	Dir string `json:"dir"`
}

type repository struct {
	ref
	Exists bool `json:"exists"`
}

type profile struct {
	Present     bool   `json:"present"`
	PathsSource string `json:"pathsSource"`
	Repos       []ref  `json:"repos"`
	Readable    *bool  `json:"readable"`
}

type project struct {
	ID             string              `json:"id"`
	Title          string              `json:"title"`
	Description    *string             `json:"description,omitempty"`
	Icon           catalog.ProjectIcon `json:"icon,omitempty"`
	Tags           []string            `json:"tags"`
	Repos          []repository        `json:"repos"`
	DefaultRepoKey *string             `json:"defaultRepoKey"`
	ArchivedAt     string              `json:"archivedAt"`
	Revision       *int                `json:"revision"`
	Profile        profile             `json:"profile"`
	Warnings       []string            `json:"warnings"`
}

type passport struct {
	Title          string          `json:"title"`
	Description    *string         `json:"description"`
	Icon           json.RawMessage `json:"icon,omitempty"`
	Tags           []string        `json:"tags"`
	Repos          []ref           `json:"repos"`
	DefaultRepoKey *string         `json:"defaultRepoKey"`
	ID             string          `json:"id,omitempty"`
	Revision       *int            `json:"expectedRevision,omitempty"`
}

type dependency struct {
	Kind  string   `json:"kind"`
	Label string   `json:"label"`
	Count int      `json:"count"`
	Items []string `json:"items"`
}

type dependencies struct {
	Items      []dependency `json:"items"`
	Archivable *bool        `json:"archivable"`
	Deletable  *bool        `json:"deletable"`
	Reasons    []string     `json:"reasons"`
}

var (
	existingID = regexp.MustCompile("^[a-z0-9][a-z0-9_-]{0,40}$")
	newID      = regexp.MustCompile("^[a-z][a-z0-9_-]{0,40}$")
	repoKey    = regexp.MustCompile("^[a-z0-9][a-z0-9_-]{0,15}$")
)

var failures = map[string]string{
	"revision_conflict":       "projectConflict",
	"factory_project":         "projectFixed",
	"exists":                  "projectExists",
	"tombstoned":              "projectExists",
	"archived":                "projectConflict",
	"not_archived":            "projectConflict",
	"dependency_check_failed": "projectBlocked",
	"has_dependencies":        "projectBlocked",
	"active_rules":            "projectBlocked",
	"profile_file_conflict":   "projectProfileConflict",
	"variable_conflict":       "projectProfileConflict",
	"profile_not_found":       "projectNoProfile",
}

// Таймаут учитывает очередь отдельных рабочих копий. Смена выделения
// отменяет весь обход, включая HTTP-запросы уже работающих исполнителей.
func Timeout(q Query) time.Duration {
	if q.Kind == "status" {
		return 45 * time.Second
	}

	return 20 * time.Second
}

// Обмен идёт через общую сессию окна. Даже после потери ответа на запись
// не повторяем команду: её мог уже применить сервер.
func exchange(ctx context.Context, port int, method, path string, input, output any) string {
	options := transport.Options{
		ErrorCodes: failures,
		NoContent:  method == "DELETE",
	}
	var data []byte

	if input != nil {
		body, err := json.Marshal(input)

		if err != nil {
			return "invalid"
		}

		data = body
		options.MIME = "application/json"
	}

	reply, failure := transport.Exchange(ctx, port, method, path, data, options)

	if failure == "" && output != nil && json.Unmarshal(reply, output) != nil {
		failure = "invalid"
	}
	switch failure {
	case "rejected":
		return "projectRejected"
	case "expired":
		return "projectExpired"
	case "offline", "invalid", "oversized":
		if method != "GET" && path != checkPath {
			return "projectUnconfirmed"
		}
	}

	return failure
}

func length(s string) int {
	return len(utf16.Encode([]rune(s)))
}

func validDir(dir string) bool {
	return strings.HasPrefix(dir, "/") && !strings.ContainsRune(dir, 0) && length(dir) <= 1024
}

// Пустой список путей допустим, пропущенный список означал бы потерю данных.
// Проверяем метки до выбора основной папки и отправляем только пары key/dir.
func validRefs(rows []ref, primary *string) bool {
	if rows == nil || len(rows) > 32 {
		return false
	}

	seen := map[string]bool{}

	for _, row := range rows {
		if !repoKey.MatchString(row.Key) || seen[row.Key] || !validDir(row.Dir) {
			return false
		}

		seen[row.Key] = true
	}

	return primary == nil || seen[*primary]
}

// Нулевая ревизия обозначает профиль без отдельного паспорта.
// Отсутствие ревизии не даёт права перезаписать такой проект.
func (p project) valid(detail bool) bool {
	if !existingID.MatchString(p.ID) || p.Title == "" || p.Revision == nil || *p.Revision < 0 ||
		p.Tags == nil || p.Repos == nil ||
		p.Profile.PathsSource != "profile" && p.Profile.PathsSource != "passport" {
		return false
	}

	// Список не запускает команды по путям. Проблема со старой записью
	// не должна закрывать доступ к исправным соседним проектам.
	if !detail {
		return true
	}

	seen := map[string]bool{}

	for _, repo := range p.Repos {
		if repo.Key == "" || seen[repo.Key] || !validDir(repo.Dir) {
			return false
		}

		seen[repo.Key] = true
	}

	if p.Description == nil || p.Profile.Repos == nil || len(p.Profile.Repos) > len(p.Repos) {
		return false
	}
	for i, r := range p.Profile.Repos {
		if p.Repos[i].ref != r {
			return false
		}
	}

	return true
}

// Проекция для формы не содержит вычисляемых полей сервера. Удаление
// иконки передаём явным null, отсутствие поля оставляет прежнюю иконку.
func (p *passport) valid() bool {
	if p == nil || p.Description == nil || strings.TrimSpace(p.Title) == "" || length(p.Title) > 120 ||
		length(*p.Description) > 2000 || p.Tags == nil || len(p.Tags) > 20 ||
		!validRefs(p.Repos, p.DefaultRepoKey) {
		return false
	}
	for _, tag := range p.Tags {
		if strings.TrimSpace(tag) == "" || length(tag) > 32 {
			return false
		}
	}

	if len(p.Icon) > 0 && string(p.Icon) != "null" {
		var icon catalog.ProjectIcon

		if json.Unmarshal(p.Icon, &icon) != nil || icon == "" {
			return false
		}
	}

	return true
}

// Метод и путь выбирает модуль. Идентификатор и ревизия приходят из одной
// выделенной карточки и не могут быть заменены вложенными полями формы.
func (q Query) valid() bool {
	switch q.Kind {
	case "list":
		return true
	case "check":
		return len(q.Repos) == 1 && validDir(q.Repos[0].Dir)
	case "create":
		return newID.MatchString(q.Project) && q.Passport.valid() && q.Revision == nil
	}

	if !existingID.MatchString(q.Project) {
		return false
	}
	switch q.Kind {
	case "detail", "dependencies", "config":
		return true
	case "status":
		return validRefs(q.Repos, nil)
	case "configure":
		return q.Confirmed && q.Edit != nil
	case "save":
		return q.Revision != nil && *q.Revision >= 0 && q.Passport.valid()
	case "archive", "restore", "delete":
		return q.Confirmed && q.Revision != nil && *q.Revision >= 0
	}

	return false
}

// Одна сессия хранит только автономное состояние окна. Для настоящего
// подключения каждый ответ получен с выбранного порта, без подстановки демо.
func New(git DemoGit) func(context.Context, int, Query) Reply {
	sample := &demo{git: git}

	return func(ctx context.Context, port int, q Query) Reply {
		if !q.valid() {
			return Reply{Error: "invalid"}
		}
		if port == 0 {
			return sample.respond(ctx, q)
		}
		switch q.Kind {
		case "list":
			return list(ctx, port)
		case "check", "status":
			return inspect(ctx, port, q)
		case "dependencies":
			return links(ctx, port, q.Project)
		case "config", "configure":
			return configure(ctx, port, q)
		}

		return document(ctx, port, q)
	}
}

// Проверяем структуру каталога и уникальность идентификаторов. Проверку
// путей каждой карточки выполняем отдельно при получении её паспорта.
func list(ctx context.Context, port int) Reply {
	var result struct{ Projects []project }

	if failure := exchange(ctx, port, "GET", "/api/projects?scope=all", nil, &result); failure != "" {
		return Reply{Error: failure}
	}

	seen := map[string]bool{}

	for _, item := range result.Projects {
		if !item.valid(false) || seen[item.ID] {
			return Reply{Error: "invalid"}
		}

		seen[item.ID] = true
	}

	if result.Projects == nil {
		return Reply{Error: "invalid"}
	}

	return Reply{Data: result.Projects}
}

// Разрешения на архивирование и удаление независимы. Пока не получены
// оба ответа, кнопки подтверждения остаются недоступны.
func links(ctx context.Context, port int, id string) Reply {
	var items dependencies

	if failure := exchange(ctx, port, "GET", "/api/projects/"+id+"/dependencies", nil, &items); failure != "" {
		return Reply{Error: failure}
	}
	if items.Items == nil || items.Reasons == nil || items.Archivable == nil || items.Deletable == nil {
		return Reply{Error: "invalid"}
	}

	return Reply{Data: items}
}

// После записи используем полную версию сервера вместе с новой ревизией.
// Удаление возвращает пустой ответ и только оно не требует паспорта.
func document(ctx context.Context, port int, q Query) Reply {
	path := "/api/projects/" + q.Project
	method := "GET"
	var input any

	switch q.Kind {
	case "detail":
		path += "?scope=all"
	case "save", "create":
		form := *q.Passport
		form.ID, form.Revision = "", q.Revision
		if q.Kind == "create" {
			method, path, form.ID = "POST", "/api/projects", q.Project
		} else {
			method = "PUT"
		}
		input = form
	case "archive", "restore":
		method, path, input = "POST", path+"/"+q.Kind, object{"expectedRevision": q.Revision}
	case "delete":
		payload := object{"expectedRevision": q.Revision}
		if failure := exchange(ctx, port, "DELETE", path, payload, nil); failure != "" {
			return Reply{Error: failure}
		}
		return Reply{Data: true}
	}

	var item project

	if failure := exchange(ctx, port, method, path, input, &item); failure != "" {
		return Reply{Error: failure}
	}
	if item.ID != q.Project || !item.valid(true) {
		if method != "GET" {
			return Reply{Error: "projectUnconfirmed"}
		}

		return Reply{Error: "invalid"}
	}

	return Reply{Data: item}
}
