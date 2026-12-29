package board

import (
	"context"
	"strings"

	"golang.org/x/net/html"
	"grigdesk.local/tools/client/core/platform/transport"
)

type Comment struct {
	Author string `json:"author"`
	Time   string `json:"time"`
	Text   string `json:"text"`
}

type Group struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// Нативное окно не загружает ресурсы из HTML трекера. Сохраняем
// переносы абзацев, видимый текст ссылок и формат обычного текста.
func plain(value string) string {
	if !strings.Contains(value, "<") || !strings.Contains(value, ">") {
		return strings.TrimSpace(html.UnescapeString(value))
	}
	reader := html.NewTokenizer(strings.NewReader(value))
	var result strings.Builder
	hidden := false
	for {
		switch reader.Next() {
		case html.ErrorToken:
			return strings.TrimSpace(result.String())
		case html.TextToken:
			if !hidden {
				result.Write(reader.Text())
			}
		case html.StartTagToken, html.SelfClosingTagToken, html.EndTagToken:
			tag := reader.Token()
			switch tag.Data {
			case "style", "script":
				hidden = tag.Type == html.StartTagToken
			case "p", "div", "li", "tr", "br", "pre":
				if result.Len() > 0 && !strings.HasSuffix(result.String(), "\n") {
					result.WriteByte('\n')
				}
			}
		}
	}
}

// Карточка и её вкладки запрашиваются отдельно. Один недоступный
// дополнительный ресурс не должен закрыть описание и чек-лист задачи.
func readCard(ctx context.Context, port int, q Query, caps Capabilities) Page {
	opts := transport.Options{Generation: q.Generation}
	switch q.Kind {
	case "groups":
		rows, failure := choices(ctx, port, q, "groups")
		return Page{
			Rows:  rows,
			Error: failure,
		}
	case "comments":
		var data struct{ Comments []Comment }
		if failure := readJSON(ctx, port, q.path()+"/comments", opts, &data); failure != "" {
			return Page{Error: failure}
		}
		if data.Comments == nil {
			return Page{Error: "invalid"}
		}
		for i := range data.Comments {
			data.Comments[i].Text = plain(data.Comments[i].Text)
		}
		return Page{Rows: data.Comments}
	}

	var raw rawTask
	if failure := readJSON(ctx, port, q.path(), opts, &raw); failure != "" {
		return Page{Error: failure}
	}
	// В старом формате source в деталях — метка совместимости.
	// Полный адрес, если он передан, обязан совпадать с проверенным контекстом.
	if raw.ID.String() != q.ID || strings.TrimSpace(raw.Title) == "" ||
		raw.Source != "" && raw.Source != "b24" && raw.Source != q.Source {
		return Page{Error: "invalid"}
	}
	task := raw.task(true)
	return Page{Task: &task, Capabilities: &caps}
}
