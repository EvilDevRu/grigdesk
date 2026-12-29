package inbox

import (
	"cmp"
	"context"

	"grigdesk.local/tools/client/core/incoming"
)

// Для поиска и счётчиков достаточно подписей и чисел. Тексты переписки,
// ссылки на задачи, имена авторов и файлов остаются в открытой карточке.
type Row struct {
	Ref       string `json:"ref"`
	Channel   string `json:"channel"`
	Label     string `json:"label"`
	Source    string `json:"source"`
	Title     string `json:"title"`
	Project   string `json:"project"`
	LastAt    int64  `json:"lastAt"`
	Total     int    `json:"total"`
	Remaining int    `json:"remaining"`
	Files     bool   `json:"files"`
}

// Несколько разных решений дают mixed даже для полностью разобранной
// карточки. Вкладку определяют только сообщения без собственного решения.
func summarize(item *incoming.Card) Row {
	row := Row{
		Ref:     item.Ref,
		Channel: item.Channel.ID,
		Label:   item.Channel.Label,
		Source:  item.Source.Title,
		Title:   cmp.Or(item.Title, item.Source.Title, item.Channel.Label),
		Project: item.Project,
		Total:   len(item.Messages),
	}
	for _, message := range item.Messages {
		row.LastAt = max(row.LastAt, message.At)
		row.Files = row.Files || len(message.Attachments) > 0
		if message.Decision == nil {
			row.Remaining++
		}
	}
	return row
}

func (r *Reply) selectItem(port int, feed *incoming.Feed, item *incoming.Card) {
	channel := feed.Channel(item.Channel.ID)
	r.Item = item
	r.ReadOnly = port == 0 || channel == nil || channel.ReadOnly || channel.Connection != "connected"
}

// Одно чтение даёт список и, по запросу широкой раскладки, одну карточку.
// Явная ссылка сильнее автовыбора. При исчезновении обращения отдаём только
// свежие строки, чтобы человек мог сам выбрать следующее.
func list(ctx context.Context, port int, q Query) Reply {
	if q.ChatID != 0 || q.ThreadID != 0 || q.Ref != "" && !incoming.ValidRef(q.Ref) {
		return Reply{Error: "invalid"}
	}
	feed, failure := incoming.Read(ctx, port, 0, 0)
	if failure != "" {
		return Reply{Error: failure}
	}

	reply := Reply{
		TaskBoards: feed.TaskBoards,
		Rows:       make([]Row, 0, len(feed.Items)),
		Partial:    len(feed.Errors) > 0,
		Truncated:  feed.Truncated,
	}
	// Карточка из темы Telegram может находиться за пределами общей страницы.
	// Для сравнения достаточно публичной ссылки без остальных данных обработчика.
	if worker := feed.Worker; worker != nil && worker.Judging != nil && incoming.ValidRef(worker.Judging.Ref) {
		reply.Judging = worker.Judging.Ref
	}

	for i := range feed.Items {
		item := &feed.Items[i]
		row := summarize(item)
		reply.Rows = append(reply.Rows, row)
		preview := q.Ref == "" && q.Preview && reply.Item == nil && (row.Remaining == 0) == q.History
		if item.Ref == q.Ref || preview {
			reply.selectItem(port, feed, item)
		}
	}
	return reply
}
