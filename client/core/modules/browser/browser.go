// Package browser передаёт серверу действия человека над вкладкой агента.
// Клиент не загружает страницу и не получает профиль или cookies Chromium.
package browser

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image/jpeg"
	"net/url"
	"regexp"
	"strings"

	"grigdesk.local/tools/client/core/platform/transport"
)

const endpoint = "/api/browser/server"

var token = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,160}$`)

type Query struct {
	Kind       string
	Previous   string
	Enabled    bool
	ChatID     string
	URL        string
	TabID      string
	GrantEpoch int64
	PageEpoch  int64
	FrameID    string
	X          float64
	Y          float64
	DeltaY     int
	Text       string
	Key        string
}

type Tab struct {
	ID         string `json:"tabId"`
	Kind       string `json:"kind"`
	Key        string `json:"key"`
	Origin     string `json:"origin"`
	PageEpoch  int64  `json:"pageEpoch"`
	GrantEpoch int64  `json:"grantEpoch"`
	Paused     bool   `json:"paused"`
	Busy       bool   `json:"busy"`
}

type Result struct {
	Target  string `json:"target,omitempty"`
	Tabs    []Tab  `json:"tabs,omitempty"`
	Tab     *Tab   `json:"tab,omitempty"`
	FrameID string `json:"frameId,omitempty"`
	Data    string `json:"data,omitempty"`
	Closed  bool   `json:"closed,omitempty"`
	Error   string `json:"error,omitempty"`
}

func target(name string) bool {
	return name == "legacy" || name == "grigdesk" || name == "server"
}

// Отбрасываем URL со схемой файлов, данными для входа или без сервера.
// Открытие ссылки в системном приложении имеет отдельную границу в Qt.
func webAddress(value string) bool {
	u, err := url.Parse(value)
	return err == nil && (u.Scheme == "http" || u.Scheme == "https") &&
		u.Hostname() != "" && u.User == nil && len(value) <= 8192 &&
		!strings.ContainsAny(value, " \r\n\t")
}

// Тип действия задаёт единственный путь и перечень полей для сервера.
// Даже если в запросе присутствует текст ввода, он не попадёт в другие команды.
func command(q Query) (string, map[string]any) {
	switch q.Kind {
	case "mode":
		if target(q.Previous) && q.Enabled != (q.Previous == "server") {
			return "/mode", map[string]any{"previous": q.Previous, "enabled": q.Enabled}
		}
	case "prepare":
		if len(q.ChatID) <= 64 && token.MatchString(q.ChatID) && webAddress(q.URL) {
			return "/prepare", map[string]any{"chatId": q.ChatID, "url": q.URL}
		}
	}
	if !token.MatchString(q.TabID) {
		return "", nil
	}

	data := map[string]any{"action": q.Kind, "tabId": q.TabID}
	switch q.Kind {
	case "frame":
		return "/tab", data
	case "pause", "resume", "close":
		if q.GrantEpoch < 1 || q.PageEpoch < 1 {
			return "", nil
		}
		data["grantEpoch"] = q.GrantEpoch
		data["pageEpoch"] = q.PageEpoch
		return "/tab", data
	}
	if !token.MatchString(q.FrameID) {
		return "", nil
	}

	data["frameId"] = q.FrameID
	switch q.Kind {
	case "click":
		if q.X < 0 || q.X >= 1 || q.Y < 0 || q.Y >= 1 {
			return "", nil
		}
		data["x"] = q.X
		data["y"] = q.Y
	case "scroll":
		if q.DeltaY < -2000 || q.DeltaY > 2000 {
			return "", nil
		}
		data["deltaY"] = q.DeltaY
	case "key":
		switch q.Key {
		case "Enter", "Tab", "Backspace", "Escape", "ArrowUp", "ArrowDown", "Control+a":
			data["key"] = q.Key
		default:
			return "", nil
		}
	case "type":
		if len(q.Text) > 40000 {
			return "", nil
		}
		data["text"] = q.Text
	default:
		return "", nil
	}
	return "/tab", data
}

// QML получает только проверенный JPEG с ограниченным размером и числом пикселей.
// Сетевые URL, SVG и произвольная строка источника в Image не попадают.
func validImage(data string) bool {
	if len(data) > base64.StdEncoding.EncodedLen(2<<20) {
		return false
	}
	raw, err := base64.StdEncoding.DecodeString(data)
	if err != nil || len(raw) > 2<<20 {
		return false
	}
	cfg, err := jpeg.DecodeConfig(bytes.NewReader(raw))
	return err == nil && cfg.Width > 0 && cfg.Width <= 1280 && cfg.Height > 0 && cfg.Height <= 4000
}

// В списке и над полем ввода разрешён только источник. Путь, запрос и
// фрагмент могут содержать приватные значения и не должны попасть в подпись.
func validTab(tab Tab) bool {
	origin, err := url.Parse(tab.Origin)
	return err == nil && origin.Scheme+"://"+origin.Host == tab.Origin && webAddress(tab.Origin) &&
		token.MatchString(tab.ID) && (tab.Kind == "chat" || tab.Kind == "task") &&
		tab.Key != "" && len(tab.Key) <= 160 && tab.GrantEpoch > 0 && tab.PageEpoch > 0
}

// Защищаем связь изображения и выбранной вкладки. Неожиданные данные
// после операции не трактуются как успешное подтверждение.
func validResult(q Query, result Result) bool {
	if q.Kind == "frame" {
		if !token.MatchString(result.FrameID) || !validImage(result.Data) {
			return false
		}
	} else if result.Data != "" || result.FrameID != "" {
		return false
	}
	switch q.Kind {
	case "status", "mode":
		if !target(result.Target) {
			return false
		}
		for _, tab := range result.Tabs {
			if !validTab(tab) {
				return false
			}
		}
		return true
	case "close":
		return result.Closed
	case "prepare":
		return result.Tab != nil && validTab(*result.Tab) && result.Tab.Kind == "chat" &&
			result.Tab.Key == q.ChatID && result.Tab.Paused
	default:
		return result.Tab != nil && validTab(*result.Tab) && result.Tab.ID == q.TabID
	}
}

// Демо не запрашивает сервер. Любая операция ввода отправляется ровно
// один раз, даже при обрыве связи после действия на странице.
func Handle(ctx context.Context, port int, q Query) Result {
	if port == 0 {
		return Result{Error: "unavailable"}
	}

	var raw []byte
	var failure string
	if q.Kind == "status" {
		raw, failure = transport.Get(ctx, port, endpoint)
	} else {
		path, fields := command(q)
		body, err := json.Marshal(fields)
		if fields == nil || err != nil {
			return Result{Error: "invalid"}
		}
		raw, failure = transport.Request(ctx, port, "POST", endpoint+path, body, "application/json")
	}
	if failure != "" {
		return Result{Error: failure}
	}
	var result Result
	if json.Unmarshal(raw, &result) != nil || !validResult(q, result) {
		return Result{Error: "invalid"}
	}
	result.Error = ""
	return result
}
