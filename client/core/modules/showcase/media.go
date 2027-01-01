package showcase

import (
	"bytes"
	"context"
	"encoding/base64"
	"image"
	"image/jpeg"
	"image/png"
	"io"

	"grigdesk.local/tools/client/core/internal/audio"
	"grigdesk.local/tools/client/core/platform/transport"
)

func artifactPath(id, artifact string) string {
	return base + "/" + id + "/artifacts/" + artifact
}

// Кадры проходят транспорт сессии, в QML не попадают URL сервера или cookie.
// Проверяем геометрию до распаковки пикселей и исключаем форматы со ссылками.
func frame(ctx context.Context, port int, q Query) Page {
	c := call{ctx: ctx, port: port}
	if !c.project("GET", q.ID, "", nil) {
		return c.page
	}
	for _, scene := range c.page.Project.Scenes {
		if scene.Frame != nil && scene.Frame.ID == q.ArtifactID {
			return readImage(ctx, port, q.ID, *scene.Frame)
		}
	}
	return Page{Error: "expired"}
}

// Лимит распакованного кадра действует независимо от количества байтов PNG.
// MIME и заголовок реального изображения должны соответствовать друг другу.
func readImage(ctx context.Context, port int, id string, a Artifact) Page {
	if !a.valid("frame") || a.Size > 5<<20 {
		return Page{Error: "filmLargeFrame"}
	}
	var buf bytes.Buffer
	kind, reason := transport.Stream(ctx, port, artifactPath(id, a.ID), &buf, a.Size, "image/png", "image/jpeg")
	if reason != "" {
		return Page{Error: reason}
	}

	var cfg image.Config
	var err error
	source := bytes.NewReader(buf.Bytes())
	if kind == "image/png" {
		cfg, err = png.DecodeConfig(source)
	} else {
		cfg, err = jpeg.DecodeConfig(source)
	}
	if err != nil || cfg.Width < 1 || cfg.Height < 1 || cfg.Width > 8192 || cfg.Height > 8192 ||
		cfg.Width*cfg.Height > 16<<20 {
		return Page{Error: "invalid"}
	}
	return Page{Image: "data:" + kind + ";base64," + base64.StdEncoding.EncodeToString(buf.Bytes())}
}

// Даже после удаления оригинала из студии можно прослушать копию сцены.
// Отдаём только заявленный в текущей редакции WAV с тем же размером.
func downloadRecording(ctx context.Context, port int, id string, recording Artifact, out io.Writer) string {
	return transport.Binary(ctx, port, artifactPath(id, recording.ID), nil,
		func(kind string, size int64, src io.Reader) string {
			if size != recording.Size {
				return "invalid"
			}
			return audio.CopyWave(out, kind, size, src)
		})
}

// Download сверяет связь с опубликованным результатом до скачивания.
// При пересборке нельзя незаметно отдать иной файл под прежним названием.
func Download(ctx context.Context, port int, id, artifact, kind string, out io.Writer) string {
	if port == 0 || !objectID.MatchString(id) || !mediaID.MatchString(artifact) {
		return "invalid"
	}
	c := call{ctx: ctx, port: port}
	if !c.project("GET", id, "", nil) {
		return c.page.Error
	}

	if kind == "wav" {
		for _, scene := range c.page.Project.Scenes {
			if scene.Audio != nil && scene.Audio.ID == artifact {
				return downloadRecording(ctx, port, id, *scene.Audio, out)
			}
		}
		return "expired"
	}

	final := c.page.Project.Final
	if final == nil {
		return "expired"
	}
	var a *Artifact
	var media string
	var limit int64
	switch kind {
	case "mp4":
		a, media, limit = &final.Video, "video/mp4", 4<<30
	case "srt":
		a, media, limit = final.Subtitles, "application/x-subrip", 16<<20
	default:
		return "invalid"
	}
	if a == nil || a.ID != artifact {
		return "expired"
	}
	if a.Size > limit {
		return "filmLargeFile"
	}

	_, reason := transport.Stream(ctx, port, artifactPath(id, a.ID), out, a.Size, media)
	return reason
}
