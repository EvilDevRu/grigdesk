// Package telegram управляет подключением и правилами одного бота.
// Тексты для просмотра приходят только из разрешённой очереди «Входящих».
package telegram

import (
	"context"
	"encoding/json"
	"regexp"
	"strconv"
	"time"

	"grigdesk.local/tools/client/core/incoming"
	"grigdesk.local/tools/client/core/platform/api"
)

const prefix = "/api/telegram/"
const maxID = 1<<53 - 1

var fingerprint = regexp.MustCompile("^telegram-rules-v1:[0-9a-f]{64}$")

type Query struct {
	Kind              string
	BotID             int64
	ChatID            int64
	ThreadID          int64
	Index             *int
	Rule              *Rule
	Fingerprint       string
	Enabled           *bool
	ActivationVersion *int64
}

type Bot struct {
	Configured       bool   `json:"configured"`
	BotID            int64  `json:"botId"`
	Username         string `json:"username"`
	CanReadAll       *bool  `json:"canReadAllGroupMessages"`
	ServiceChatID    int64  `json:"serviceChatId"`
	ServiceChatTitle string `json:"serviceChatTitle"`
}

type Pult struct {
	Confirmed bool   `json:"confirmed"`
	Pending   bool   `json:"pending"`
	ChatTitle string `json:"chatTitle"`
	ChatHint  string `json:"chatHint"`
}

type Poll struct {
	Running       bool  `json:"running"`
	Conflict      bool  `json:"conflict"`
	LastMessageAt int64 `json:"lastMessageAt"`
	LastError     *struct {
		Code string `json:"code"`
	} `json:"lastError"`
}

type Status struct {
	Bot        *Bot   `json:"bot"`
	Connection string `json:"connection"`
	Pult       Pult   `json:"pult"`
	Poll       *Poll  `json:"poll"`
}

type Chat struct {
	ID       int64  `json:"id"`
	Title    string `json:"title"`
	Username string `json:"username"`
	Type     string `json:"type"`
	Forum    bool   `json:"isForum"`
	LastAt   int64  `json:"lastAt"`
}

type Contact struct {
	ID   json.Number `json:"id"`
	Name string      `json:"name"`
}

type Page struct {
	ProjectNames map[string]string `json:"projectNames,omitempty"`
	Error        string            `json:"error,omitempty"`
	Status       *Status           `json:"status,omitempty"`
	Channel      *incoming.Channel `json:"channel,omitempty"`
	Policy       *Policy           `json:"policy,omitempty"`
	RulesError   string            `json:"rulesError,omitempty"`
	ChatsError   string            `json:"chatsError,omitempty"`
	Chats        []Chat            `json:"chats,omitempty"`
	Topics       []Chat            `json:"topics,omitempty"`
	ChatID       int64             `json:"chatId,omitempty"`
	Users        []Contact         `json:"users,omitempty"`
	Groups       []Contact         `json:"groups,omitempty"`
	Partial      bool              `json:"partial,omitempty"`
	Feed         *incoming.Feed    `json:"feed,omitempty"`
}

// Время на список включает проверку владельца после чтения.
// Драйвер трекера получает отдельную очередь и собственный срок.
func Timeout(q Query) time.Duration {
	if q.Kind == "tracker" {
		return 45 * time.Second
	}
	return 30 * time.Second
}

// Демо отвечает только на чтение. Ввести токен или код в обычном запросе
// нельзя: для них есть отдельный вход Secret вне очереди JSON.
func Handle(ctx context.Context, port int, q Query) Page {
	switch q.Kind {
	case "list":
		return overview(ctx, port)
	case "tracker":
		return tracker(ctx, port)
	case "topics", "source":
		if q.BotID <= 0 || q.ChatID == 0 || q.ChatID < -maxID || q.ChatID > maxID ||
			q.ThreadID < 0 || q.ThreadID > maxID {
			return Page{Error: "invalid"}
		}
		page := selection(ctx, port, q)
		if page.Error == "" {
			if failure := checkBot(ctx, port, q.BotID); failure != "" {
				return Page{Error: failure}
			}
		}
		return page
	case "save", "remove", "agent":
		return edit(ctx, port, q)
	default:
		return control(ctx, port, q, nil)
	}
}

// Возвращаем только публичные свойства бота. Произвольный текст ошибки,
// подсказка токена и реквизиты подключения для рендера не требуются.
func status(ctx context.Context, port int) (*Status, string) {
	var data Status
	if failure := api.Read(ctx, port, prefix+"status", example.Status, &data); failure != "" {
		return nil, failure
	}
	if data.Bot == nil || data.Bot.BotID < 0 || data.Bot.BotID > maxID {
		return nil, "invalid"
	}
	switch data.Connection {
	case "connected", "connecting", "degraded", "disconnecting", "disconnected", "switching":
		return &data, ""
	}
	return nil, "invalid"
}

func checkBot(ctx context.Context, port int, id int64) string {
	current, failure := status(ctx, port)
	if failure != "" {
		return failure
	}
	if current.Bot.BotID != id {
		return "tgChanged"
	}
	return ""
}

// Ошибка правил не блокирует восстановление подключения. Состояние очереди
// также независимо: отсутствие плагина Inbox не должно скрывать настройки.
func overview(ctx context.Context, port int) Page {
	s, failure := status(ctx, port)
	if failure != "" {
		return Page{Error: failure}
	}
	page := Page{
		Status:  s,
		Channel: incoming.ReadChannel(ctx, port, "telegram"),
	}
	if port == 0 {
		page.ProjectNames = example.ProjectNames
	}

	if s.Bot.BotID == 0 {
		return page
	}
	var chats struct{ Chats []Chat }
	page.ChatsError = api.Read(ctx, port, prefix+"chats", example.Chats, &chats)
	if page.ChatsError == "" {
		page.Chats, page.ChatsError = directory(chats.Chats, false)
	}
	page.Policy, page.RulesError = readPolicy(ctx, port)
	if failure := checkBot(ctx, port, s.Bot.BotID); failure != "" {
		return Page{Error: failure}
	}
	return page
}

// Числа адреса должны оставаться точными и различимыми после переноса
// в JavaScript. Нулевым threadId клиент обозначает выбор всего чата.
func directory(rows []Chat, topics bool) ([]Chat, string) {
	if rows == nil {
		return nil, "invalid"
	}
	ids := make(map[int64]bool)
	for _, row := range rows {
		if row.ID == 0 || row.ID < -maxID || row.ID > maxID || topics && row.ID < 0 || ids[row.ID] {
			return nil, "invalid"
		}
		ids[row.ID] = true
	}
	return rows, ""
}

// Темы доступны из каталога, тексты — только через правила «Входящих».
// В обоих случаях вызывающий проверит владельца после получения ответа.
func selection(ctx context.Context, port int, q Query) Page {
	if q.Kind == "source" {
		feed, failure := incoming.Read(ctx, port, q.ChatID, q.ThreadID)
		return Page{
			Feed:  feed,
			Error: failure,
		}
	}

	var data struct{ Topics []Chat }
	path := prefix + "chats/" + strconv.FormatInt(q.ChatID, 10) + "/topics"
	if failure := api.Read(ctx, port, path, example.Topics, &data); failure != "" {
		return Page{Error: failure}
	}
	topics, failure := directory(data.Topics, true)
	return Page{
		Topics: topics,
		ChatID: q.ChatID,
		Error:  failure,
	}
}

// Обе части справочника могут быть недоступны независимо. Для сохранённого
// числового значения форма в этом случае оставляет вариант с его номером.
func tracker(ctx context.Context, port int) Page {
	var users struct{ Users []Contact }
	var groups struct{ Groups []Contact }
	a := api.Read(ctx, port, "/api/tracker/users", example.Tracker, &users)
	b := api.Read(ctx, port, "/api/tracker/groups", example.Tracker, &groups)
	if a != "" {
		users.Users = nil
	}
	if b != "" {
		groups.Groups = nil
	}

	return Page{
		Groups:  groups.Groups,
		Users:   users.Users,
		Partial: users.Users == nil || groups.Groups == nil,
	}
}
