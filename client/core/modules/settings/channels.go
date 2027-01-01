package settings

import (
	"context"
	"encoding/json"
	"strconv"
	"strings"

	"grigdesk.local/tools/client/core/incoming"
)

// Представление общей настройки подключения не включает фрагмент токена,
// идентификатор личного чата или записи входящих сообщений.
type channel struct {
	Configured bool   `json:"configured"`
	Account    string `json:"account"`
	Name       string `json:"name"`
	State      string `json:"state"`
	Problem    string `json:"problem,omitempty"`
	Cleanup    bool   `json:"cleanup"`
	Conflict   bool   `json:"conflict"`
}

type channelRecord struct {
	Configured     *bool
	Connection     string
	Reason         string
	RepositoryID   string
	FullName       string
	CleanupPending bool
	Bot            struct {
		Configured *bool
		BotID      int64
		Username   string
	}
	Poll struct{ Conflict bool }
}

// У Telegram состояние бота и получение сообщений разделены. У GitHub
// ожидающий очистки webhook остаётся видимым даже после отключения приёма.
func readChannel(ctx context.Context, port int, name string) Reply {
	raw, reason := exchange(ctx, port, "GET", "/api/"+name+"/status", nil)
	if reason != "" {
		return failure(reason)
	}
	var record channelRecord
	if json.Unmarshal(raw, &record) != nil {
		return failure("invalid")
	}

	result := channel{State: record.Connection}
	if name == "github" && record.Configured != nil {
		result.Configured = *record.Configured
		result.Account = record.RepositoryID
		result.Name = record.FullName
		result.Cleanup = record.CleanupPending
		result.Problem = incoming.GitHubErrors()[record.Reason]
	} else if name == "telegram" && record.Bot.Configured != nil {
		result.Configured = *record.Bot.Configured
		if record.Bot.BotID > 0 {
			result.Account = strconv.FormatInt(record.Bot.BotID, 10)
		}
		if record.Bot.Username != "" {
			result.Name = "@" + record.Bot.Username
		}
		result.Conflict = record.Poll.Conflict
	} else {
		return failure("invalid")
	}
	return Reply{Info: result}
}

// Выдаём только поля штатной формы. Токен передаётся однократно, без
// сохранения в профиле. Смену владельца выполняют отдельным отключением.
func channelBody(q Query) fields {
	if q.Action == "recheck" || q.Action == "disconnect" {
		return fields{}
	}
	token := strings.TrimSpace(q.Input["token"])
	if q.Action != "connect" || token == "" || !text(4096)(token) || strings.ContainsAny(token, "\r\n") {
		return nil
	}
	body := fields{"token": token}
	if q.Resource == "github" {
		for _, key := range []string{"owner", "repo"} {
			value := strings.TrimSpace(q.Input[key])
			if !identifier.MatchString(value) {
				return nil
			}
			body[key] = value
		}
	}
	return body
}

// Сервер не принимает ревизию подключения. Перед изменением сверяем
// доступную идентичность с тем каналом, который человек видел в диалоге.
func changeChannel(ctx context.Context, port int, q Query) Reply {
	body := channelBody(q)
	if body == nil {
		return failure("invalid")
	}
	page := readChannel(ctx, port, q.Resource)
	if page.Error != "" {
		return page
	}
	current := page.Info.(channel)
	if q.Action == "connect" {
		if current.Configured || current.Cleanup {
			return failure("settingsConflict")
		}
	} else if q.Target == "" || q.Target != current.Account {
		return failure("settingsConflict")
	}

	raw, reason := exchange(ctx, port, "POST", "/api/"+q.Resource+"/"+q.Action, body)
	if reason != "" {
		return mutationError(reason)
	}
	var ack struct {
		OK         bool
		Configured *bool
	}
	if json.Unmarshal(raw, &ack) != nil || q.Resource == "github" && ack.Configured == nil ||
		q.Resource == "telegram" && !ack.OK {
		return mutationError("invalid")
	}
	return Reply{}
}
