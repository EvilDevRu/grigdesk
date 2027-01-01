package sound

import (
	"context"
	"encoding/json"
	"io"
	"slices"
	"strings"
	"time"

	"grigdesk.local/tools/client/core/internal/audio"
	"grigdesk.local/tools/client/core/platform/api"
	"grigdesk.local/tools/client/core/platform/transport"
)

const base = "/api/sound"
const takes = base + "/takes/"

var problems = map[string]string{
	"plugin_disabled":   "soundDisabled",
	"bad_speech":        "soundBadSpeech",
	"unreadable":        "soundUnreadable",
	"bad_audio":         "soundBadAudio",
	"bad_duration":      "soundBadDuration",
	"audio_large":       "soundLarge",
	"voice_failed":      "soundVoiceFailed",
	"voice_unavailable": "soundVoiceMissing",
	"audio_unavailable": "chatMediaMissing",
	"decoder_missing":   "soundNoDecoder",
	"sound_busy":        "soundBusy",
	"take_missing":      "soundMissing",
	"library_full":      "soundFull",
	"library_error":     "soundStorageError",
	"cancelled":         "soundCancelled",
}

// Timeout включает холодную проверку пакета. Время синтеза ограничивает ещё
// и сервер, отказ или отмена не порождают автоматического второго вызова.
func Timeout(q Query) time.Duration {
	switch q.Kind {
	case "speak", "voices":
		return 6 * time.Minute
	case "import":
		return 90 * time.Second
	default:
		return 30 * time.Second
	}
}

type allowAudio func(id, file string) bool

// У новой записи один непрозрачный адрес на всё время операции.
// Путь из карточки чата допускается только в закрытом теле импорта.
func (q Query) request(allow allowAudio) (method, path string, input any) {
	switch q.Kind {
	case "list":
		return "GET", base, nil
	case "voices":
		return "GET", base + "/voices", nil
	case "speak":
		if q.Speech != nil && q.Speech.valid() {
			return "POST", takes + strings.ReplaceAll(api.OperationID(), "-", "") + "/speak", q.Speech
		}
	case "import":
		if q.Import != nil && slices.Contains(categories, q.Import.Kind) &&
			allow != nil && allow(q.Import.ChatID, q.Import.File) {
			return "POST", takes + strings.ReplaceAll(api.OperationID(), "-", "") + "/import", q.Import
		}
	case "save":
		if audio.ValidTake(q.ID) && q.Saved != nil {
			return "PUT", takes + q.ID, map[string]bool{"saved": *q.Saved}
		}
	case "delete":
		if audio.ValidTake(q.ID) {
			return "DELETE", takes + q.ID, nil
		}
	}
	return "", "", nil
}

// New связывает проверку ссылок чата в точке сборки приложения. Команда с
// произвольным именем, действием или адресом не становится сетевым запросом.
func New(allow allowAudio) func(context.Context, int, Query) Page {
	return func(ctx context.Context, port int, q Query) Page {
		method, path, input := q.request(allow)
		if path == "" || port == 0 {
			return Page{Error: "invalid"}
		}

		var data []byte
		opts := transport.Options{ErrorCodes: problems, MapServerErrors: true}
		if input != nil {
			data, _ = json.Marshal(input)
			opts.MIME = "application/json"
		}

		raw, reason := transport.Exchange(ctx, port, method, path, data, opts)
		if reason != "" {
			return Page{Error: reason}
		}

		var page Page
		if json.Unmarshal(raw, &page) != nil || page.Error != "" {
			return Page{Error: "invalid"}
		}
		if q.Kind == "voices" {
			if !page.validProfiles() {
				return Page{Error: "invalid"}
			}
		} else if !page.validTakes() || method == "POST" && path != takes+page.Selected+"/"+q.Kind {
			return Page{Error: "invalid"}
		}
		return page
	}
}

// Download отдаёт поток напрямую в дескриптор Qt. Заголовок RIFF, длина
// и тип проверяются до публикации файла в плеере или каталоге пользователя.
func Download(ctx context.Context, port int, id string, out io.Writer) string {
	if port == 0 || !audio.ValidTake(id) {
		return "invalid"
	}

	const suffix = "/audio"
	return transport.Binary(ctx, port, takes+id+suffix, nil, func(kind string, n int64, src io.Reader) string {
		return audio.CopyWave(out, kind, n, src)
	})
}
