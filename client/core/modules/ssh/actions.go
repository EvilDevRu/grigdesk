package ssh

import (
	"context"
	"encoding/json"
	"slices"
	"time"

	"grigdesk.local/tools/client/core/platform/api"
	"grigdesk.local/tools/client/core/platform/transport"
)

const (
	profiles = "/api/ssh/connections"
	sessions = "/api/ssh/sessions"
	jsonType = "application/json"
)

// Проверка ключа требует отдельного подключения к удалённому серверу.
// Срок сетевой операции не управляется данными из профиля.
func Timeout(q Query) time.Duration {
	if q.Kind == "probe" {
		return 35 * time.Second
	}
	return 15 * time.Second
}

// Два списка представляют один снимок окна. При частичном отказе
// оставляем предыдущий снимок, чтобы не потерять работающий терминал.
func list(ctx context.Context, port int) Reply {
	var saved struct{ Connections []Profile }
	var live struct{ Sessions []Session }
	if err := api.Read(ctx, port, profiles, nil, &saved); err != "" {
		return Reply{Error: err}
	}
	if err := api.Read(ctx, port, sessions, nil, &live); err != "" {
		return Reply{Error: err}
	}
	d := Directory{Profiles: saved.Connections, Sessions: live.Sessions}
	if !d.valid() {
		return Reply{Error: "invalid"}
	}
	return Reply{Directory: &d}
}

// Проверяем набор полей по виду операции до обращения к демо или к сети.
// Бинарный вход вынесен из общего обработчика JSON в отдельную точку.
func (q Query) valid() bool {
	switch q.Kind {
	case "list":
		return true
	case "probe", "remove":
		return q.Profile.valid()
	case "save":
		return q.Profile.Target.valid() && (q.Profile.ID == "" || validID.MatchString(q.Profile.ID))
	case "close", "grant", "revoke":
		return validID.MatchString(q.ID)
	case "approval":
		return validID.MatchString(q.ID) && q.Generation > 0 && q.AutoApprove != nil
	case "trust", "replace":
		return q.Check.valid(q.Profile) && ((q.Kind == "trust" && q.Check.Status == "unknown") ||
			(q.Kind == "replace" && q.Check.Status == "changed"))
	}
	return false
}

// Единственный путь записи обычных полей. Даже у DELETE посылаем Origin,
// а текст удалённой ошибки не интерпретируем как строку интерфейса.
func write(ctx context.Context, port int, method, path string, body, result any) string {
	data, err := json.Marshal(body)
	if err != nil {
		return "invalid"
	}
	raw, failure := transport.Request(ctx, port, method, path, data, jsonType)
	if failure != "" {
		return failure
	}
	if json.Unmarshal(raw, result) != nil {
		return "invalid"
	}
	return ""
}

// Успех подтверждения относится к тому же отпечатку, который видел человек.
// Замена ключа и первое доверие различаются на всём пути до сервера.
func verify(ctx context.Context, port int, q Query) Reply {
	var check Check
	if q.Kind == "probe" {
		path := profiles + "/" + q.Profile.ID + "/host-key/probe"
		if failure := write(ctx, port, "POST", path, struct{}{}, &check); failure != "" {
			if failure == "offline" {
				return Reply{Error: "sshProbeFailed"}
			}
			return Reply{Error: failure}
		}
	} else {
		var ack struct {
			OK      bool
			HostKey HostKey
		}
		path := "/api/ssh/host-key/" + q.Check.Challenge
		body := map[string]string{"decision": q.Kind}
		if failure := write(ctx, port, "POST", path, body, &ack); failure != "" {
			return Reply{Error: failure}
		}
		if !ack.OK || ack.HostKey != q.Check.Current {
			return Reply{Error: "invalid"}
		}
		check = Check{Status: "trusted", Decision: "accepted", Current: ack.HostKey}
	}
	if !check.valid(q.Profile) {
		return Reply{Error: "invalid"}
	}
	return Reply{Check: &check}
}

// Передаём только поля редактирования. Идентификатор подставляет сервер,
// существующий профиль должен вернуться под старым идентификатором.
func save(ctx context.Context, port int, profile Profile) Reply {
	path, method := profiles, "POST"
	if profile.ID != "" {
		path += "/" + profile.ID
		method = "PUT"
	}
	var saved Profile
	failure := write(ctx, port, method, path, profile.Target, &saved)
	if failure == "expired" {
		return Reply{Error: "sshConflict"}
	}
	if failure != "" {
		return Reply{Error: failure}
	}
	if !saved.valid() || profile.ID != "" && saved.ID != profile.ID {
		return Reply{Error: "invalid"}
	}
	return Reply{Profile: &saved}
}

// Старые запросы выдачи и отзыва допуска сохраняют прежнее тело.
// Смена режима требует явного решения и нового снимка с тем же идентификатором.
func changeAccess(ctx context.Context, port int, q Query) Reply {
	body := struct {
		Allowed            bool  `json:"allowed"`
		AutoApprove        *bool `json:"autoApprove,omitempty"`
		ExpectedGeneration int   `json:"expectedGeneration,omitempty"`
	}{Allowed: q.Kind != "revoke"}
	if q.Kind == "approval" {
		body.AutoApprove = q.AutoApprove
		body.ExpectedGeneration = q.Generation
	}

	var updated Session
	path := sessions + "/" + q.ID + "/agent-access"
	if err := write(ctx, port, "PUT", path, body, &updated); err != "" {
		return Reply{Error: err}
	}
	if !updated.valid() || updated.ID != q.ID || *updated.Allowed != body.Allowed {
		return Reply{Error: "expired"}
	}

	if q.Kind == "approval" {
		if updated.AutoApprove == nil || *updated.AutoApprove != *q.AutoApprove ||
			updated.Generation != q.Generation+1 {
			return Reply{Error: "expired"}
		}
	} else if updated.AutoApprove != nil && *updated.AutoApprove {
		return Reply{Error: "expired"}
	}
	return Reply{Session: &updated}
}

// Для подключений и сессий пути заданы модулем, QML передаёт только данные.
// Доступ меняется только по идентификатору сессии и явному решению человека.
func Handle(ctx context.Context, port int, q Query) Reply {
	if !q.valid() {
		return Reply{Error: "invalid"}
	}
	if port == 0 {
		return sample.handle(q)
	}
	switch q.Kind {
	case "list":
		return list(ctx, port)
	case "probe", "trust", "replace":
		return verify(ctx, port, q)
	case "save":
		return save(ctx, port, q.Profile)
	case "grant", "revoke", "approval":
		return changeAccess(ctx, port, q)
	case "remove", "close":
		path := sessions + "/" + q.ID
		if q.Kind == "remove" {
			path = profiles + "/" + q.Profile.ID
		}
		var ack struct{ OK bool }
		if err := write(ctx, port, "DELETE", path, struct{}{}, &ack); err != "" {
			return Reply{Error: err}
		}
		if !ack.OK {
			return Reply{Error: "expired"}
		}
		return Reply{}
	}
	return Reply{Error: "invalid"}
}

// Пароль никогда не входит в JSON. Сверяем адрес, роль и пользователя перед
// однократной записью, поскольку профиль могли изменить в другом окне.
func Open(ctx context.Context, port int, q Query, secret []byte) Reply {
	defer clear(secret)
	if q.Kind != "open" || !q.Check.valid(q.Profile) || q.Check.Status != "trusted" {
		return Reply{Error: "invalid"}
	}
	if port == 0 {
		return sample.handle(q)
	}
	if len(secret) == 0 || len(secret) > 16*1024 {
		return Reply{Error: "sshPasswordRequired"}
	}

	var current Directory
	if err := api.Read(ctx, port, profiles, nil, &current); err != "" {
		return Reply{Error: err}
	}
	if !slices.Contains(current.Profiles, q.Profile) {
		return Reply{Error: "sshProfileChanged"}
	}
	path := profiles + "/" + q.Profile.ID + "/sessions"
	raw, failure := transport.Request(ctx, port, "POST", path, secret, "application/octet-stream")
	if failure == "offline" {
		return Reply{Error: "sshOpenFailed"}
	}
	if failure != "" {
		return Reply{Error: failure}
	}
	var opened struct{ Session Session }
	s := &opened.Session
	if json.Unmarshal(raw, &opened) != nil || !s.valid() || s.Connection != q.Profile.ID ||
		s.Target != q.Profile.Target || *s.Allowed {
		return Reply{Error: "invalid"}
	}
	return Reply{Session: s}
}
