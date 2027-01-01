// Package incoming задаёт общую проекцию карточек и управление приёмом каналов.
// Нативные адреса не извлекаются из ссылок и не попадают в сообщения.
package incoming

import (
	"context"
	_ "embed"
	"encoding/json"
	"regexp"
	"slices"
	"strconv"

	"grigdesk.local/tools/client/core/platform/api"
	"grigdesk.local/tools/client/core/platform/transport"
)

//go:embed demo.json
var demo []byte

type Channel struct {
	ID            string `json:"id"`
	Plugin        string `json:"plugin"`
	Connection    string `json:"connection"`
	Participation string `json:"participation"`
	Version       *int64 `json:"activationVersion"`
	ReadOnly      bool   `json:"readOnly"`
}

type Decision struct {
	ID      string `json:"decisionId"`
	Version int    `json:"version"`
	Status  string `json:"status"`
	TaskID  string `json:"taskId"`
	TaskURL string `json:"taskUrl"`
}

type Attachment struct {
	Kind  string `json:"kind"`
	Label string `json:"displayLabel"`
	Name  string `json:"name"`
	Size  int64  `json:"size"`
}

type Message struct {
	Ref    string `json:"messageRef"`
	At     int64  `json:"occurredAt"`
	Author struct {
		Name string `json:"name"`
	} `json:"author"`
	Text        string       `json:"text"`
	Attachments []Attachment `json:"attachments"`
	Decision    *Decision    `json:"decision"`
}

type Card struct {
	Ref      string `json:"ref"`
	Revision string `json:"revision"`
	Channel  struct {
		ID    string `json:"id"`
		Label string `json:"label"`
	} `json:"channel"`
	Source struct {
		Title string `json:"title"`
		URL   string `json:"url"`
	} `json:"source"`
	Title    string    `json:"title"`
	Project  string    `json:"project"`
	Messages []Message `json:"messages"`
}

type TaskBoard struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Generation  int64  `json:"generation"`
	Primary     bool   `json:"primary"`
	Projects    bool   `json:"projects"`
	Attachments bool   `json:"attachments"`
}

type Feed struct {
	TaskBoards []TaskBoard `json:"taskBoards"`
	Items      []Card      `json:"items"`
	Channels   []Channel   `json:"channels"`
	Worker     *struct {
		Judging *struct {
			Ref string `json:"ref"`
		} `json:"judging,omitempty"`
	} `json:"worker,omitempty"`
	Errors []struct {
		Channel string `json:"channel"`
	} `json:"errors,omitempty"`
	Truncated bool `json:"truncated"`
}

var reference = regexp.MustCompile("^[A-Za-z0-9_-]+$")
var revision = regexp.MustCompile("^v1_[A-Za-z0-9_-]{43}$")

// Статус и команды подключения используют одни коды GitHub. Оба экрана
// получают только ключи каталога, без ответов провайдера и адреса вебхука.
func GitHubErrors() map[string]string {
	return map[string]string{
		"github_token_invalid":         "prefTokenInvalid",
		"github_forbidden":             "prefTokenInvalid",
		"github_callback_unconfigured": "githubCallback",
		"github_callback_invalid":      "githubCallback",
		"github_hook_changed":          "githubHookChanged",
		"github_issues_disabled":       "githubIssuesDisabled",
		"github_not_found":             "githubNotFound",
	}
}

// Ссылка непрозрачна. Проверяем только алфавит и длину перед подстановкой
// в сегмент маршрута. Владелец и версия проверяются заново на сервере.
func ValidRef(value string) bool {
	return len(value) <= 8192 && reference.MatchString(value)
}

func ValidRevision(value string) bool {
	return revision.MatchString(value)
}

// Канал с ошибкой или без версии активации непригоден для записи.
// Нулевое значение версии допустимо до первого включения приёма.
func (f *Feed) Channel(id string) *Channel {
	for _, failure := range f.Errors {
		if failure.Channel == id {
			return nil
		}
	}
	for i, c := range f.Channels {
		if c.ID == id && c.Plugin == "enabled" && c.Version != nil && *c.Version >= 0 {
			return &f.Channels[i]
		}
	}
	return nil
}

// Недоступность «Входящих» не мешает просматривать подключение источника.
// Отсутствие канала отличается от выключенного пользователем приёма.
func ReadChannel(ctx context.Context, port int, id string) *Channel {
	var state Feed
	if api.Read(ctx, port, "/api/inbox/status", demo, &state) != "" {
		return nil
	}
	return state.Channel(id)
}

// Старый сервер не умеет фильтровать по источнику. Отказ ручки не даёт
// права подставить общую очередь или угадать тему по подписи сообщения.
func Read(ctx context.Context, port int, chat, thread int64) (*Feed, string) {
	var feed Feed
	if thread < 0 || chat == 0 && thread != 0 {
		return nil, "invalid"
	}
	if port == 0 || chat == 0 {
		if failure := api.Read(ctx, port, "/api/inbox", demo, &feed); failure != "" {
			return nil, failure
		}
		if port == 0 && chat != 0 {
			feed.demoSource(chat, thread)
		}
	} else {
		filter := map[string]any{
			"sourceId": strconv.FormatInt(chat, 10),
			"threadId": nil,
		}
		if thread != 0 {
			filter["threadId"] = strconv.FormatInt(thread, 10)
		}
		body, _ := json.Marshal(filter)
		path := "/api/inbox/channels/telegram/source"
		raw, failure := transport.Request(ctx, port, "POST", path, body, "application/json")
		if failure == "expired" {
			return nil, "tgSourceUnavailable"
		}
		if failure != "" {
			return nil, failure
		}
		if json.Unmarshal(raw, &feed) != nil {
			return nil, "invalid"
		}
	}
	if feed.Items == nil || feed.Channels == nil {
		return nil, "invalid"
	}
	if chat != 0 {
		feed.Worker = nil
		if len(feed.Channels) != 1 || feed.Channel("telegram") == nil {
			return nil, "tgInboxUnavailable"
		}
	}
	for _, item := range feed.Items {
		if !ValidRef(item.Ref) || !ValidRevision(item.Revision) || len(item.Messages) == 0 ||
			chat != 0 && item.Channel.ID != "telegram" {
			return nil, "invalid"
		}
		for _, message := range item.Messages {
			if !ValidRef(message.Ref) {
				return nil, "invalid"
			}
		}
	}
	return &feed, ""
}

// Демо использует одни карточки для общей очереди и просмотра чата.
// Как и сервер, отбираем их по адресу, не извлекая его из заголовка или URL.
func (f *Feed) demoSource(chat, thread int64) {
	sources := map[string]struct{ chat, thread int64 }{
		"demo_mayak":    {-1001951034501, 124},
		"demo_payment":  {-1001951034501, 162},
		"demo_delivery": {-1001951034501, 210},
		"demo_push":     {-1001951034503, 0},
		"demo_csv":      {-1001951034504, 0},
	}
	f.Channels = slices.DeleteFunc(f.Channels, func(c Channel) bool {
		return c.ID != "telegram"
	})
	f.Items = slices.DeleteFunc(f.Items, func(item Card) bool {
		source := sources[item.Ref]
		return source.chat != chat || thread != 0 && source.thread != thread
	})
}

// Источник выбирает свой канал до отправки команды. Версия и подтверждение
// относятся к этому каналу даже при одинаковых версиях двух источников.
func Participate(ctx context.Context, port int, channel, action string, version *int64) string {
	if port == 0 || version == nil || *version < 0 || action != "activate" && action != "deactivate" {
		return "invalid"
	}
	changed, disconnected := "tgChanged", "tgReadOnly"
	if channel == "github" {
		changed, disconnected = "githubChanged", "githubChanged"
	} else if channel != "telegram" {
		return "invalid"
	}

	data, _ := json.Marshal(map[string]int64{"activationVersion": *version})
	path := "/api/inbox/channels/" + channel + "/" + action
	raw, failure := transport.Exchange(ctx, port, "POST", path, data, transport.Options{
		MIME: "application/json",
		ErrorCodes: map[string]string{
			"stale_activation":     changed,
			"channel_disconnected": disconnected,
		},
	})
	if failure != "" {
		return failure
	}
	var reply struct {
		Channel    struct{ ID string }
		Activation struct{ Participation string }
	}
	if json.Unmarshal(raw, &reply) != nil || reply.Channel.ID != channel ||
		action == "activate" && reply.Activation.Participation != "active" ||
		action == "deactivate" && reply.Activation.Participation != "deactivated" {
		return "tgUncertain"
	}
	return ""
}
