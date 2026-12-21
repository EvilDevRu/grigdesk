package video

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"math"
	"slices"
)

//go:embed demo.json
var examples []byte

var exampleIDs = []string{"demo-1", "demo-2"}

// Автономный пример проходит обычные декодеры. На устройстве не открываются
// файлы пользователя и не запускаются распознавание, модель или ffmpeg.
func example(q Query) Page {
	var data struct {
		Files []json.RawMessage
		Plan  json.RawMessage
	}
	if json.Unmarshal(examples, &data) != nil || len(data.Files) != len(exampleIDs) {
		return Page{Error: "invalid"}
	}
	if q.Kind == "status" {
		if index := slices.Index(exampleIDs, q.JobID); index >= 0 {
			return status(data.Files[index])
		}
		return Page{Error: "videoExpired"}
	}
	if !slices.Equal(q.JobIDs, exampleIDs) {
		return Page{Error: "invalid"}
	}
	if q.Kind == "plan" {
		return plan(data.Plan)
	}
	first := status(data.Files[0]).Duration
	start, end, part := 0.0, first, 0
	if q.At >= first {
		start, end, part = first, first+status(data.Files[1]).Duration, 1
	}
	from := max(start, math.Round(q.At)-float64(q.Window))
	to := min(end, math.Round(q.At)+float64(q.Window))
	if to <= from {
		return Page{}
	}
	name := fmt.Sprintf("abc1234567890123/p%d-%05d-%03ds.mp4", part, int(from-start), int(to-from))
	return Page{Clip: &clip{
		Name:  name,
		At:    q.At,
		From:  from,
		To:    to,
		Bytes: int64(to-from) * 95000,
	}}
}
