package board

import (
	"context"
	"encoding/json"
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

type Analysis struct {
	State      string   `json:"state"`
	Summary    string   `json:"summary"`
	Complexity float64  `json:"complexity"`
	Risk       float64  `json:"risk"`
	Route      string   `json:"route"`
	Stale      bool     `json:"stale"`
	Questions  []string `json:"questions,omitempty"`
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
		var data struct {
			Groups []struct {
				ID   json.Number
				Name string
			}
		}
		if failure := readJSON(ctx, port, q.prefix()+"/groups", opts, &data); failure != "" {
			return Page{Error: failure}
		}
		if data.Groups == nil {
			return Page{Error: "invalid"}
		}
		groups := make([]Group, 0, len(data.Groups))
		for _, raw := range data.Groups {
			if numberPattern.MatchString(raw.ID.String()) && strings.TrimSpace(raw.Name) != "" {
				groups = append(groups, Group{ID: raw.ID.String(), Name: strings.TrimSpace(raw.Name)})
			}
		}
		return Page{Rows: groups}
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
	case "analysis":
		return readAnalysis(ctx, port, q)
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

// Оценка живёт в GrigDesk. Не смешиваем старое числовое пространство
// с оценками адресных задач, даже если числовые номера совпали.
func readAnalysis(ctx context.Context, port int, q Query) Page {
	var data struct {
		Task     json.Number
		Source   string
		Status   struct{ State, Source string }
		Stale    []string
		Analysis *struct {
			Summary          string
			Complexity, Risk float64
			Route            string `json:"route_guess"`
			Questions        []struct{ Text string }
		}
	}
	opts := transport.Options{Generation: q.Generation}
	if failure := readJSON(ctx, port, q.analysisPath(), opts, &data); failure != "" {
		return Page{Error: failure}
	}
	if data.Task.String() != q.ID || data.Source != q.Source ||
		data.Status.Source != "" && data.Status.Source != q.Source {
		return Page{Error: "expired"}
	}
	a := Analysis{State: data.Status.State, Stale: len(data.Stale) != 0}
	if value := data.Analysis; value != nil {
		a.Summary = plain(value.Summary)
		a.Complexity, a.Risk, a.Route = value.Complexity, value.Risk, value.Route
		for _, question := range value.Questions {
			if text := strings.TrimSpace(question.Text); text != "" {
				a.Questions = append(a.Questions, text)
			}
		}
	}
	return Page{Analysis: &a}
}
