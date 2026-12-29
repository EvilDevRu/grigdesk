package chats

import (
	_ "embed"
	"encoding/json"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"grigdesk.local/tools/client/core/catalog"
	"grigdesk.local/tools/client/core/internal/chat"
)

//go:embed demo.json
var examples []byte

var demo demoStore

type demoStore struct {
	sync.Mutex
	chats []conversation
}

type conversation struct {
	chat.Head
	Messages []chat.Message
}

// Фиксируем исполнителя примера до редактирования чата и сохраняем интервалы реплик.
// И чтение, и первая запись инициализируют его под одной блокировкой на весь процесс.
func (store *demoStore) loadExamples() bool {
	if store.chats != nil {
		return true
	}

	var rows []conversation
	if json.Unmarshal(examples, &rows) != nil || len(rows) == 0 {
		return false
	}

	shift := time.Now().UnixMilli() - rows[0].Updated
	for i := range rows {
		rows[i].Updated += shift
		for j := range rows[i].Messages {
			message := &rows[i].Messages[j]
			message.SentAt += shift
			if message.Role == "assistant" && message.Model == "" {
				model := rows[i].ModelRef
				message.ModelRef = &model
			}
		}
	}
	store.chats = rows
	return true
}

// Демо использует ту же форму страницы и направление курсора, что и сервер.
// Небольшой размер порции позволяет проверить обе кнопки без большой фикстуры.
func (store *demoStore) page(q Query) Page {
	store.Lock()
	defer store.Unlock()
	if !store.loadExamples() {
		return Page{Error: "invalid"}
	}
	chats := store.chats
	summary := &Summary{}

	offset := 0
	if q.Kind == "history" && q.Cursor != "" {
		value, err := strconv.Atoi(q.Cursor)
		if err != nil || value < 1 {
			return Page{Error: "expired"}
		}
		offset = value
	}

	needle := strings.ToLower(strings.TrimSpace(q.Search))
	rows := []chat.Head{}
	for _, row := range chats {
		if q.Kind == "history" {
			if row.ID != q.ChatID {
				continue
			}
			end := len(row.Messages) - offset
			if end < 0 || (end == 0 && offset != 0) {
				return Page{Error: "expired"}
			}
			start := max(0, end-5)
			page := historyPage(row.Head, row.Messages[start:end], "")
			if start > 0 {
				page.Cursor = strconv.Itoa(len(row.Messages) - start)
			}
			return page
		}
		if row.Archived {
			summary.Archived++
		} else {
			summary.Active++
		}
		if row.Unread {
			summary.Unread++
		}
		if q.Filter == "working" || q.Filter == "waiting" || (q.Filter == "unread" && !row.Unread) {
			continue
		}
		if q.Project != "" && q.Project != row.Project {
			continue
		}
		if row.Archived != q.Archived {
			continue
		}

		matched := strings.Contains(strings.ToLower(row.Title), needle)
		for _, message := range row.Messages {
			if matched || strings.Contains(strings.ToLower(message.Text), needle) {
				matched = true
				row.Preview = message.Text
				if needle != "" {
					break
				}
			}
		}
		if matched {
			rows = append(rows, row.Head)
		}
	}

	if q.Kind == "history" {
		return Page{Error: "expired"}
	}

	slices.SortStableFunc(rows, func(a, b chat.Head) int {
		if a.Pinned == b.Pinned {
			return 0
		}
		if a.Pinned {
			return -1
		}
		return 1
	})
	// Новая карточка перед первой порцией сдвигает числовую позицию.
	// Продолжаем с первой ещё не показанной карточки по её ключу.
	if q.Cursor != "" {
		offset = slices.IndexFunc(rows, func(row chat.Head) bool {
			return row.ID == q.Cursor
		})
		if offset < 0 {
			return Page{Error: "expired"}
		}
	}

	end := min(offset+8, len(rows))
	page := Page{Rows: rows[offset:end], Summary: summary}
	if end < len(rows) {
		page.Cursor = rows[end].ID
	}
	return page
}

// Пример живёт до закрытия приложения. Он не читает содержимое файлов, не запускает
// исполнителя и не выдаёт искусственный ответ за результат работы модели.
func (store *demoStore) edit(q Query) Page {
	store.Lock()
	defer store.Unlock()
	now := time.Now().UnixMilli()
	if !store.loadExamples() {
		return Page{Error: "invalid"}
	}
	if (q.Kind == "new" || q.Kind == "options") && !q.Options.SupportedBy(catalog.Sample().Models) {
		return Page{Error: "noModel"}
	}
	if q.Kind == "new" {
		head := chat.Head{ID: q.ChatID, Title: strings.TrimSpace(q.Title), Updated: now}
		store.chats = append([]conversation{{Head: head}}, store.chats...)
	}
	for i := range store.chats {
		c := &store.chats[i]
		if c.ID != q.ChatID {
			continue
		}
		if (q.Kind == "send" || q.Kind == "options" || q.Kind == "workspace") && !c.CanEdit(q.Revision) {
			return Page{Error: "expired"}
		}
		switch q.Kind {
		case "delete":
			store.chats = slices.Delete(store.chats, i, i+1)
			return Page{ChatID: q.ChatID}
		case "workspace":
			c.Workdir, c.TaskID = q.Options.Workdir, q.Options.TaskID
			if c.TaskID != nil {
				c.BoardTask = nil
			}
			c.Project = c.Workdir.ProjectID
		case "new", "options":
			if q.Kind == "options" {
				q.Options.Workdir, q.Options.TaskID = c.Workdir, c.TaskID
				q.Options.BoardTask = c.BoardTask
			}
			c.Options = q.Options
			c.Project = c.Workdir.ProjectID
			c.Model = c.ModelRef.Model
			c.ContextWindow = 128000
		case "send":
			if err := c.CheckTarget(); err != "" {
				return Page{Error: err}
			}
			msg := q.draft().Message(now, "")
			for _, value := range q.Files {
				msg.Attachments = append(msg.Attachments, chat.Attachment{Name: fileName(value)})
			}
			c.Messages = append(c.Messages, msg)
			c.Updated = now
		case "pin":
			c.Pinned = q.Value
		case "archive":
			c.Archived = q.Value
		case "rename":
			c.Title = strings.TrimSpace(q.Title)
		case "unread":
			c.Unread = q.Value
		default:
			return Page{Error: "invalid"}
		}
		c.Revision++
		head := c.Head
		return Page{Chat: &head}
	}
	return Page{Error: "expired"}
}
