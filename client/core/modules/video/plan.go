package video

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image/jpeg"
	"strings"

	"grigdesk.local/tools/client/core/internal/meeting"
	"grigdesk.local/tools/client/core/platform/transport"
)

type frame struct {
	Name string  `json:"name"`
	At   float64 `json:"at"`
}

type clip struct {
	Name  string  `json:"name"`
	At    float64 `json:"at"`
	From  float64 `json:"from"`
	To    float64 `json:"to"`
	Bytes int64   `json:"bytes"`
}

type draft struct {
	Title       string   `json:"title"`
	Description string   `json:"description"`
	Confidence  float64  `json:"confidence"`
	Reason      string   `json:"reason"`
	At          *float64 `json:"at"`
	Segments    []int    `json:"segments"`
	Frame       *frame   `json:"frame"`
}

// И план, и фрагмент строятся по тем же jobIds в порядке файлов.
// Сервер не получает путь к оригиналу, локальный текст и отредактированные задачи.
func post(
	ctx context.Context, port int, action string, payload map[string]any, decode func([]byte) Page,
) Page {
	body, err := json.Marshal(payload)
	if err != nil {
		return Page{Error: "invalid"}
	}
	// При отказе внешней модели plan-tasks возвращает 502 с машинным кодом причины.
	opts := transport.Options{
		MIME:            "application/json",
		ErrorCodes:      failures,
		MapServerErrors: action == "plan-tasks",
	}
	raw, failure := transport.Exchange(ctx, port, "POST", "/api/media/"+action, body, opts)
	if failure != "" {
		return Page{Error: failure}
	}
	return decode(raw)
}

// Индексы реплик у модели начинаются с единицы. Вне обработанного префикса
// нельзя показывать связь задачи с произвольным местом записи.
func plan(raw []byte) Page {
	var data struct {
		OK        bool
		Model     string
		Truncated bool
		Count     int
		Tasks     []draft
	}
	if json.Unmarshal(raw, &data) != nil || !data.OK || data.Count < 1 ||
		data.Tasks == nil || len(data.Tasks) > 20 {
		return Page{Error: "videoBadPlan"}
	}
	for _, row := range data.Tasks {
		if strings.TrimSpace(row.Title) == "" || row.Confidence < 0 || row.Confidence > 1 ||
			len(row.Segments) == 0 || len(row.Segments) > data.Count {
			return Page{Error: "videoBadPlan"}
		}
		if row.At != nil && *row.At < 0 {
			return Page{Error: "videoBadPlan"}
		}
		if f := row.Frame; f != nil && (!meeting.Frame(f.Name) || f.At < 0) {
			return Page{Error: "videoBadPlan"}
		}
		for index, i := range row.Segments {
			if i < 1 || i > data.Count || index > 0 && i <= row.Segments[index-1] {
				return Page{Error: "videoBadPlan"}
			}
		}
	}
	return Page{
		Model:     data.Model,
		Truncated: data.Truncated,
		Tasks:     data.Tasks,
	}
}

// Пустой фрагмент допустим у аудиозаписи. Отличаем его от оборванного
// ответа, чтобы сохранить возможность повторить нарезку.
func cut(raw []byte) Page {
	var data struct{ Clip json.RawMessage }
	if json.Unmarshal(raw, &data) != nil || data.Clip == nil {
		return Page{Error: "invalid"}
	}
	if string(data.Clip) == "null" {
		return Page{}
	}
	var c clip
	if json.Unmarshal(data.Clip, &c) != nil || !meeting.Clip(c.Name) || c.Bytes < 0 ||
		c.From < 0 || c.To <= c.From || c.To-c.From > 180 || c.At < c.From || c.At > c.To {
		return Page{Error: "invalid"}
	}
	return Page{Clip: &c}
}

// Картинку запрашиваем с обычной сессией GrigDesk. Qt не получает
// произвольного URL, cookies и ответа с неконтролируемыми размерами.
func frameImage(ctx context.Context, port int, name string) Page {
	if !meeting.Frame(name) || port == 0 {
		return Page{Error: "invalid"}
	}
	body, failure := transport.Get(ctx, port, "/api/media/frame/"+name)
	if failure != "" {
		return Page{Error: failure}
	}
	size, err := jpeg.DecodeConfig(bytes.NewReader(body))
	if err != nil || size.Width > 8192 || size.Height > 8192 || size.Width*size.Height > 16<<20 {
		return Page{Error: "invalid"}
	}
	return Page{Image: "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(body)}
}
