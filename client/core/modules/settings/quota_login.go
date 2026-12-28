package settings

import (
	"context"
	"encoding/json"
	"net/url"
	"regexp"

	"grigdesk.local/tools/client/core/internal/directory"
)

var loginID = regexp.MustCompile(`^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$`)

const quotaLoginPath = "/api/providers/qwen/browser-credentials"

type loginReply struct {
	State     string
	AttemptID string
	URL       string
	RetryMs   int
	Keys      []struct {
		ID      string
		Current bool
	}
}

// Подтверждение использует только прежний ключ этого аккаунта. Список ключей,
// их маски и значения не попадают в QML даже при ошибке выбора.
func (login loginReply) currentKey() string {
	for _, key := range login.Keys {
		if key.Current && (key.ID == "current" || loginID.MatchString(key.ID)) {
			return key.ID
		}
	}
	return ""
}

// Сервер задаёт интервал после каждого шага. Ссылку разрешаем открывать
// только на странице входа кабинета, никогда на адресе из произвольного ответа.
func (login loginReply) waiting(start bool) Reply {
	if login.RetryMs < 250 || login.RetryMs > 300000 {
		return failure("invalid")
	}

	info := fields{"retryMs": login.RetryMs}
	if start {
		link, err := url.Parse(login.URL)
		if err != nil || link.User != nil || link.Scheme+"://"+link.Host != directory.QwenCloudOrigin ||
			!loginID.MatchString(login.AttemptID) {
			return failure("invalid")
		}
		info["url"] = login.URL
		info["attemptId"] = login.AttemptID
	}

	return Reply{Info: info}
}

// Повторный вход служит только для квоты Individual. При сохранении получаем
// текущий ключ подтверждённого аккаунта от сервера, а не из запроса окна.
func quotaLogin(ctx context.Context, port int, q Query) Reply {
	if q.ID != "qwen" || len(q.Input) != 0 || !oneOf("start", "poll", "cancel", "save")(q.Action) {
		return failure("invalid")
	}

	body := fields{"action": q.Action}
	if q.Action != "start" {
		if !loginID.MatchString(q.Target) {
			return failure("invalid")
		}
		body["attemptId"] = q.Target
	}

	if q.Action == "save" {
		body["action"] = "poll"
	}

	raw, reason := exchange(ctx, port, "POST", quotaLoginPath, body)
	if reason != "" {
		return failure(reason)
	}

	var login loginReply
	if json.Unmarshal(raw, &login) != nil {
		return failure("invalid")
	}

	switch {
	case q.Action == "start" && login.State == "open":
		return login.waiting(true)
	case q.Action == "cancel" && login.State == "cancelled":
		return Reply{}
	case q.Action == "poll" && login.State == "waiting":
		return login.waiting(false)
	case (q.Action == "poll" || q.Action == "save") && login.State == "ready":
		key := login.currentKey()
		if key == "" {
			return failure("prefQuotaAccount")
		}
		if q.Action == "poll" {
			return Reply{Info: fields{"ready": true}}
		}

		body["action"] = "save"
		body["keyId"] = key
		raw, reason = exchange(ctx, port, "POST", quotaLoginPath, body)
		if reason != "" {
			return mutationError(reason)
		}
		var saved struct{ State string }
		if json.Unmarshal(raw, &saved) != nil || saved.State != "saved" {
			return mutationError("invalid")
		}
		return Reply{}
	}

	return failure("invalid")
}
