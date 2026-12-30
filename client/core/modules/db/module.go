package db

import (
	"context"
	"encoding/json"
	"regexp"
	"strings"
	"time"

	"grigdesk.local/tools/client/core/platform/transport"
)

const api = "/api/db/"
const sshAPI = "/api/ssh/"

var idPattern = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,128}$`)

type client struct {
	ctx  context.Context
	port int
}

type body = map[string]any

// Установщик и запросы консоли возвращают идентификатор фоновой работы.
// В ожидании пароля драйверу может понадобиться больше времени на вход.
func Timeout(q Query) time.Duration {
	switch q.Kind {
	case "open", "openSSH", "probe", "schema", "metadata", "previewCell", "testTunnel", "testDB",
		"install", "apply":
		return time.Minute
	}
	return 15 * time.Second
}

// Разрешаем только известные машинные коды. Текст исключения входа и поля
// ответа драйвера могут содержать пароль и в пользовательскую форму не идут.
func failure(code string) string {
	if !strings.HasPrefix(code, "api:") {
		return code
	}
	switch strings.TrimPrefix(code, "api:") {
	case "session_not_found", "session_lost", "already_resolved", "not_found", "turn_lost", "origin_mismatch":
		return "dbExpired"
	case "ssh_session_not_found", "ssh_forward_unavailable", "trust_required", "challenge_not_found":
		return "dbTunnelLost"
	case "engine_not_found", "engine_restart_required", "engine_replacing", "engine_recovery_required":
		return "dbEngineMissing"
	case "invalid_profile", "project_not_found":
		return "dbBadProfile"
	case "duplicate_selector":
		return "dbDuplicate"
	case "chat_scope_unavailable", "invalid_grant", "chat_access_required":
		return "dbGrantUnavailable"
	case "ambiguous_session":
		return "dbConflict"
	case "session_busy":
		return "dbWaitQuery"
	case "connection_failed":
		return "dbTestFailed"
	case "cell_unavailable":
		return "dbCellUnavailable"
	case "invalid_metadata", "metadata_unavailable":
		return "dbMetadataUnavailable"
	case "read_only_required":
		return "dbReadRequired"
	case "plugin_disabled":
		return "dbDisabled"
	}
	return "dbFailed"
}

// Путь строит модуль, а обязательные поля проверяет обработчик команды.
// Даже успешный HTTP иногда содержит отказ операции без кода статуса 4xx.
func (c client) read(method, path string, data any, dest any) string {
	var raw []byte
	var err error
	mime := ""
	if data != nil {
		raw, err = json.Marshal(data)
		if err != nil {
			return "invalid"
		}
		mime = "application/json"
	}
	raw, code := transport.SessionRequest(c.ctx, c.port, method, path, raw, mime, "")
	if code != "" {
		return failure(code)
	}
	var status struct {
		OK    *bool
		Error string
	}
	if json.Unmarshal(raw, &status) != nil || string(raw) == "null" {
		return "invalid"
	}
	if status.OK != nil && !*status.OK {
		return failure("api:" + status.Error)
	}
	if dest != nil && json.Unmarshal(raw, dest) != nil {
		return "invalid"
	}
	return ""
}

// Пароль передаётся только один раз в теле двоичного запроса. Для профиля
// с туннелем сервер проверяет проект и поколение конкретной SSH-сессии.
func (c client) open(q Query) Reply {
	path := api + "profiles/" + q.ID + "/sessions?access=chat"
	if q.Kind == "openSSH" {
		path = sshAPI + "connections/" + q.ID + "/sessions"
	}
	test := ""
	switch q.Kind {
	case "testTunnel":
		test = "tunnel"
	case "testDB":
		test = "database"
	}
	if test != "" {
		path = api + "profiles/" + q.ID + "/check?test=" + test
	}
	secret := []byte(q.Password)
	defer clear(secret)
	raw, code := transport.SessionRequest(
		c.ctx, c.port, "POST", path, secret, "application/octet-stream", q.Tunnel,
	)
	if code != "" {
		return Reply{Error: failure(code)}
	}
	if test != "" {
		var reply struct {
			OK   bool
			Test string
		}
		if json.Unmarshal(raw, &reply) != nil || !reply.OK || reply.Test != test {
			return Reply{Error: "dbTestFailed"}
		}
		return Reply{State: test}
	}
	var response struct{ Session struct{ ID string } }
	if json.Unmarshal(raw, &response) != nil || !idPattern.MatchString(response.Session.ID) {
		return Reply{Error: "invalid"}
	}
	return Reply{ID: response.Session.ID}
}

// Все идентификаторы являются одним сегментом пути. Клиент не принимает
// команды с произвольным URL, заголовком SSH или неявным разрешением доступа.
func valid(q Query) bool {
	tunnelAllowed := q.Kind == "open" || q.Kind == "testDB" || q.Kind == "testTunnel"
	if q.Tunnel != "" && (!tunnelAllowed || !idPattern.MatchString(q.Tunnel)) {
		return false
	}
	secretAllowed := q.Kind == "open" || q.Kind == "openSSH" || q.Kind == "testDB"
	if q.Password != "" && !secretAllowed || len(q.Password) > 16384 {
		return false
	}
	switch q.Kind {
	case "list", "watch", "ssh", "install", "currentJob":
		return q.ID == ""
	case "save":
		return (q.Profile.ID == "" || idPattern.MatchString(q.Profile.ID)) && validProfile(q.Profile)
	case "grant", "scope":
		if !idPattern.MatchString(q.ID) || !idPattern.MatchString(q.ChatKey) || q.Generation <= 0 {
			return false
		}
		scoped := q.Scope == "schema" || q.Scope == "read"
		if q.Kind == "scope" {
			return scoped
		}
		validDuration := q.Duration == "15m" || q.Duration == "session" ||
			q.Duration == "turn" && idPattern.MatchString(q.RunID)
		return validDuration && (scoped || q.Scope == "")
	case "inspect":
		return idPattern.MatchString(q.ID) && idPattern.MatchString(q.SessionID) &&
			idPattern.MatchString(q.ChatKey) && (q.Phase == "execute" || q.Phase == "release")
	case "answer":
		return idPattern.MatchString(q.ID) && (q.Phase == "execute" || q.Phase == "release")
	case "trust":
		return idPattern.MatchString(q.ID) && (q.Mode == "trust" || q.Mode == "replace")
	case "query":
		return idPattern.MatchString(q.ID) && strings.TrimSpace(q.Text) != "" &&
			len(q.Text) <= 80000 && len(q.Params) <= 512
	case "previewCell":
		return idPattern.MatchString(q.ID) && idPattern.MatchString(q.SourceID) &&
			q.Index >= 0 && q.Index < 10000 && q.Field != "" && len(q.Field) <= 1024 &&
			(q.Value == nil || len(*q.Value) <= 262144)
	case "metadata":
		switch q.Mode {
		case "columns", "indexes", "relations", "ddl":
			return idPattern.MatchString(q.ID) && q.Text != "" && len(q.Text) <= 1024
		}
		return false
	case "testTunnel":
		return idPattern.MatchString(q.ID) && q.Tunnel != ""
	case "poll":
		return idPattern.MatchString(q.ID) && idPattern.MatchString(q.SessionID)
	case "open", "remove", "close", "schema", "testDB", "targets", "revoke", "probe", "openSSH", "cancel",
		"job", "apply", "cancelJob", "closeSSH", "example":
		return idPattern.MatchString(q.ID)
	}
	return false
}

// Проверяем обязательные поля до передачи в транспорт или демо.
// Формат имени базы и ограничения движка проверит сервер при сохранении.
func validProfile(p Profile) bool {
	for _, field := range []string{p.Label, p.ProjectID, p.Host, p.User} {
		if strings.TrimSpace(field) == "" {
			return false
		}
	}

	return idPattern.MatchString(p.Engine) && p.Port > 0 && p.Port <= 65535 &&
		(p.Role == "read" || p.Role == "write") && (p.Via == "direct" || p.Via == "ssh")
}

// Handle привязывает команду к типу ответа и владельцу операции.
// Демо никогда не пытается открыть сетевое соединение, включая ошибки ввода.
func Handle(ctx context.Context, port int, q Query) Reply {
	preview := ""
	if q.Kind == "browse" || q.Kind == "prepareBrowse" {
		preview = pageText(q)
		if preview == "" {
			return Reply{Error: "invalid"}
		}
		if q.Kind == "prepareBrowse" {
			return Reply{PreviewText: preview}
		}
		q.Kind = "query"
		q.Text = preview
		q.Params = nil
	}
	if !valid(q) {
		return Reply{Error: "invalid"}
	}

	var reply Reply
	if port == 0 {
		reply = demo.handle(q)
	} else {
		reply = client{ctx, port}.handle(q)
	}
	// Редактор получает ровно отправленную команду просмотра из генератора Go.
	// Произвольный SQL из ответа сервера в поле ввода не переносится.
	if reply.Error == "" {
		reply.PreviewText = preview
	}
	return reply
}

// Сюда попадают только проверенные команды для выбранного сервера.
// Все операции используют общий контекст с ограничением времени.
func (c client) handle(q Query) Reply {
	switch q.Kind {
	case "list":
		return c.catalog()
	case "watch":
		return c.watch()
	case "save":
		return c.save(q.Profile)
	case "remove":
		return Reply{Error: c.read("DELETE", api+"profiles/"+q.ID, nil, nil)}
	case "open", "openSSH", "testDB", "testTunnel":
		return c.open(q)
	case "ssh", "probe", "trust", "closeSSH":
		return c.sshCommand(q)
	case "job", "install", "apply", "cancelJob", "currentJob":
		return c.driver(q)
	case "schema", "metadata", "previewCell", "query", "poll", "cancel":
		return c.console(q)
	default:
		return c.access(q)
	}
}

// Для записи профиля исключаем id и любые поля сессии из тела.
// Выбор между обновлением и созданием зависит только от текущего профиля.
func (c client) save(p Profile) Reply {
	method, path := "POST", api+"profiles"
	if p.ID != "" {
		method, path = "PUT", path+"/"+p.ID
		p.ID = ""
	}
	var result Profile
	code := c.read(method, path, p, &result)
	if code == "" && result.ID == "" {
		code = "invalid"
	}
	return Reply{
		ID:    result.ID,
		Error: code,
	}
}

// Включение выполняется только через новый адресный маршрут. При старом
// сервере не повторяем выдачу с менее строгими правами на весь проект.
func (c client) access(q Query) Reply {
	path := api + "sessions/" + q.ID
	var result Reply
	switch q.Kind {
	case "targets":
		result.Error = c.read("GET", path+"/targets", nil, &result)
	case "grant", "scope":
		result.Error = c.permissions(q, path)
	case "revoke":
		result.Error = c.read("PUT", path+"/agent-access", body{"allowed": false}, nil)
	case "close":
		result.Error = c.read("DELETE", path, nil, nil)
	case "inspect":
		var response struct{ Detail *request }
		code := c.read("GET", api+"requests/"+q.ID, nil, &response)
		if code != "" {
			return Reply{Error: code}
		}

		item := response.Detail
		if item == nil || item.PID != q.ID || item.SessionID != q.SessionID ||
			item.ChatKey != q.ChatKey || item.Phase != q.Phase ||
			(q.Phase == "release") != (item.Preview != nil) || item.Query == "" {
			return Reply{Error: "invalid"}
		}
		result.Detail = item
	case "answer":
		data := body{
			"allow": q.Allow,
			"phase": q.Phase,
		}
		if q.Phase == "release" && q.Allow {
			data["fields"] = append([]string{}, q.Fields...)
		}
		result.Error = c.read("POST", api+"requests/"+q.ID, data, nil)
	default:
		result.Error = "invalid"
	}
	return result
}

// Ограничение «Только схема» нельзя отправить как лишнее поле прежнему
// серверу. Смена объёма прав не продлевает срок и не заменяет получателя.
func (c client) permissions(q Query, path string) string {
	data := body{
		"chatKey":    q.ChatKey,
		"generation": q.Generation,
	}
	method, endpoint := "PUT", "/chat-access"
	if q.Scope != "" {
		endpoint = "/chat-permissions"
		data["scope"] = q.Scope
	}
	if q.Kind == "scope" {
		method = "PATCH"
	} else {
		data["duration"] = q.Duration
		data["runId"] = q.RunID
	}
	var granted session
	if code := c.read(method, path+endpoint, data, &granted); code != "" {
		return code
	}
	g := granted.ChatAccess
	if !granted.AgentAllowed || granted.ID != q.ID || g == nil || g.ChatKey != q.ChatKey ||
		q.Kind == "grant" && g.Duration != q.Duration || q.Scope != "" && g.Scope != q.Scope {
		return "dbGrantUnavailable"
	}
	return ""
}
