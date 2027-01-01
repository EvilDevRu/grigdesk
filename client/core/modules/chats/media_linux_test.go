//go:build linux && !android

package chats

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"grigdesk.local/tools/client/core/internal/testserver"
	shared "grigdesk.local/tools/shared/chat"
)

// Отдельные слова «прослушать» и «скачать» не меняют права ссылки.
// Декодирование один раз сохраняет пробелы, национальные алфавиты и знак процента.
func TestMediaPath(t *testing.T) {
	for source, expected := range map[string]string{
		"/dir/песня%20(2).WAV":                   "/dir/песня (2).WAV",
		"sandbox:/mnt/data/export.opus":          "/mnt/data/export.opus",
		"file:///tmp/50%25.flac":                 "/tmp/50%.flac",
		"/dir/Клип%20(2).MOV":                    "/dir/Клип (2).MOV",
		"sandbox:/mnt/data/demo.mp4":             "/mnt/data/demo.mp4",
		"./demo.mkv":                             "demo.mkv",
		"./sound/with space.m4a":                 "sound/with space.m4a",
		"sound/%2520%23.aac":                     "sound/%20#.aac",
		"/api/chat/attachment/id-two%20wins.mp3": "/api/chat/attachment/id-two wins.mp3",
	} {
		if got := MediaPath(source); got != expected {
			t.Errorf("%q → %q", source, got)
		}
	}
	for _, source := range []string{
		"//host/song.mp3", "https://example.test/other.mp3", "data:audio/x,1.mp3", "blob:x.wav",
		"file://host/a.wav", "sandbox://host/a.wav", "file:test.wav", "grigdesk-play:secret.wav",
		"/api/other.mp3", "/api/chat/attachment/a%2Fb.wav", "file:///api/chat/attachment/file.wav",
		"../outside.wav", "%2e%2e/test.mp3", "./%2Fhost/a.wav", "a/.git/x.wav", ".state/a.wav",
		".wav", "/recordings/.mp3", "/api/chat/attachment/.oga",
		"https://example.test/a.mp4", "../video.avi", "file://host/a.mkv", "demo.mp4.desktop",
		"../a.ogg", "x.wav?d=1", "x.wav#", "a%00b.ogg", "a%E2%80%AE.ogg", "a%FF.ogg", "x.html",
		"sound.mp3.exe", "data%3Atest.wav", "sound%5Cpath.wav", strings.Repeat("x", 4096) + ".ogg",
	} {
		if got := MediaPath(source); got != "" {
			t.Errorf("Принята посторонняя ссылка %q → %q", source, got)
		}
	}
}

// Один и тот же WebM может быть записью голоса или видео. Подмена дорожки,
// неверный MIME и случайный файл TypeScript не должны пройти как ролик.
func TestVideoDownload(t *testing.T) {
	const vp9 = "\x1a\x45\xdf\xa3...webm...A_OPUS...V_VP9"
	const packet = "\x47\x40\x11\x10\x00"
	packets := strings.Repeat(packet+strings.Repeat("\x00", 183), 4)
	samples := map[string]string{
		"clip.mp4":   "\x00\x00\x00\x20ftypisom",
		"clip.mpg4":  "\x00\x00\x00\x20ftypmp42",
		"clip.m4v":   "\x00\x00\x00\x20ftypM4V ",
		"clip.MOV":   "\x00\x00\x00\x14ftypqt  ",
		"clip.qt":    "\x00\x00\x00\x14ftypqt  ",
		"clip.3gp":   "\x00\x00\x00\x1cftyp3gp4",
		"clip.3gpp":  "\x00\x00\x00\x1cftyp3gp6",
		"clip.3g2":   "\x00\x00\x00\x1cftyp3g2a",
		"clip.3gpp2": "\x00\x00\x00\x1cftyp3g2b",
		"clip.mkv":   "\x1a\x45\xdf\xa3...matroska...V_MPEG4/ISO/AVC",
		"clip.webm":  vp9,
		"clip.avi":   "RIFF....AVI LIST",
		"clip.divx":  "RIFF....AVI LIST",
		"clip.mpeg":  "\x00\x00\x01\xba",
		"clip.mpg":   "\x00\x00\x01\xb3",
		"clip.mpe":   "\x00\x00\x01\xba",
		"clip.m1v":   "\x00\x00\x01\xb3",
		"clip.m2v":   "\x00\x00\x01\xb3",
		"clip.vob":   "\x00\x00\x01\xba",
		"clip.ts":    packets,
		"clip.m2t":   packets,
		"clip.m2ts":  strings.Repeat("...."+packets[:188], 4),
		"clip.MTS":   strings.Repeat("...."+packets[:188], 4),
		"clip.wmv":   asfHeader + asfVideo,
		"clip.asf":   asfHeader + asfVideo,
		"clip.flv":   "FLV\x01\x05",
		"clip.f4v":   "\x00\x00\x00\x20ftypf4v ",
		"clip.ogv":   "OggS...\x80theora",
	}
	suffix := strings.Repeat("\x00", 8192)
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "GET" && r.URL.Path == "/api/chat/attachment/film.webm" {
			w.Header().Set("Content-Type", "application/octet-stream")
			fmt.Fprint(w, vp9)
			return
		}

		var input map[string]string
		if r.Method != "POST" || r.URL.Path != "/api/chat/first/media" ||
			json.NewDecoder(r.Body).Decode(&input) != nil || len(input) != 1 {
			t.Error("Неверный запрос видео")
			w.WriteHeader(404)
			return
		}

		name := input["path"]
		data := samples[name]
		kind := shared.VideoMIME(name)
		switch name {
		case "source.ts", "source.mts":
			data = "export const message = 'hello'"
		case "wrong.3g2", "wrong.f4v":
			data = samples["clip.mp4"]
		case "wrong.asf":
			data = asfHeader + asfAudio
		case "wrong.mp4":
			data = samples["clip.avi"]
		case "wrong.webm", "wrong.weba":
			data = vp9
			kind = "audio/webm"
		case "big.mkv":
			w.Header().Set("Content-Length", fmt.Sprint(videoLimit+1))
			w.Header().Set("Content-Type", kind)
			return
		}

		w.Header().Set("Content-Type", kind)
		w.Header().Set("Content-Length", fmt.Sprint(len(data+suffix)))
		fmt.Fprint(w, data+suffix)
	})
	for name, prefix := range samples {
		var out bytes.Buffer
		reason := DownloadMedia(t.Context(), port, "first", name, &out)
		if reason != "" || out.String() != prefix+suffix {
			t.Errorf("%s: %s (%d байт)", name, reason, out.Len())
		}
	}

	var out bytes.Buffer
	token := "/api/chat/attachment/film.webm"
	if reason := DownloadMedia(t.Context(), port, "first", token, &out); reason != "" || out.String() != vp9 {
		t.Errorf("Видеовложение: %s", reason)
	}
	for _, file := range []string{"wrong.mp4", "wrong.webm", "wrong.weba", "source.ts", "source.mts",
		"wrong.3g2", "wrong.f4v", "wrong.asf", "big.mkv"} {
		out.Reset()
		if reason := DownloadMedia(t.Context(), port, "first", file, &out); reason != "invalid" || out.Len() != 0 {
			t.Errorf("Не отклонён %q: %s", file, reason)
		}
	}
}

// Проверяем все семейства контейнеров, а также обычное вложение старого сервера.
// Некорректный ответ не должен попасть в итоговый файл даже с подходящим расширением.
func TestAudioDownload(t *testing.T) {
	samples := map[string]string{
		"wav":  "RIFF....WAVEfmt ",
		"wave": "RF64....WAVEfmt ",
		"mp3":  "ID3\x04\x00\x00\x00\x00\x00\x00\xff\xfb\x90\x64",
		"flac": "fLaC\x00\x00\x00\x22",
		"ogg":  "OggS...\x01vorbis",
		"oga":  "OggS...Speex   ",
		"opus": "OggS...OpusHead",
		"aac":  "\xff\xf1\x50\x80",
		"m4a":  "\x00\x00\x00\x20ftypM4A ",
		"m4b":  "\x00\x00\x00\x20ftypisom",
		"aif":  "FORM....AIFF",
		"aiff": "FORM....AIFF",
		"aifc": "FORM....AIFC",
		"amr":  "#!AMR\n",
		"caf":  "caff\x00\x01\x00\x00desc",
		"wma": "\x30\x26\xb2\x75\x8e\x66\xcf\x11\xa6\xd9\x00\xaa\x00\x62\xce\x6c" +
			"\x40\x9e\x69\xf8\x4d\x5b\xcf\x11\xa8\xfd\x00\x80\x5f\x5c\x44\x2b",
		"weba": "\x1a\x45\xdf\xa3...webm...A_OPUS",
		"webm": "\x1a\x45\xdf\xa3...webm...A_VORBIS",
	}
	suffix := strings.Repeat("\x00", 8192)
	record := "Проверка 100% (1)."
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "GET" && r.URL.RequestURI() == "/api/chat/attachment/token-a%20b.wav" {
			w.Header().Set("Content-Type", "application/octet-stream")
			fmt.Fprint(w, samples["wav"])
			return
		}

		var input map[string]string
		if r.Method != "POST" || r.URL.RequestURI() != "/api/chat/first/media" ||
			r.Header.Get("Content-Type") != "application/json" || r.Header.Get("Origin") == "" ||
			json.NewDecoder(r.Body).Decode(&input) != nil || len(input) != 1 {
			t.Error("Неверный запрос файла")
			w.WriteHeader(404)
			return
		}

		name := input["path"]
		data := samples[strings.TrimPrefix(name, record)] + suffix
		w.Header().Set("Content-Type", shared.AudioMIME(name))
		switch name {
		case "missing.wav":
			w.WriteHeader(404)
			return
		case "wrong.wav":
			w.Header().Set("Content-Type", "text/html")
			data = samples["wav"]
		case "too-big.wav":
			w.Header().Set("Content-Length", fmt.Sprint(audioLimit+1))
			return
		case "broken.wav":
			w.Header().Set("Content-Length", "8000")
			fmt.Fprint(w, samples["wav"])
			return
		case "fake.wav":
			data = "<html>отказ</html>"
		case "no-mime.wav":
			w.Header().Set("Content-Type", "application/octet-stream")
			data = samples["wav"]
		default:
			if !strings.HasPrefix(name, record) {
				t.Error("Неожиданный файл", name)
			}
		}

		w.Header().Set("Content-Length", fmt.Sprint(len(data)))
		fmt.Fprint(w, data)
	})

	for ext, prefix := range samples {
		var out bytes.Buffer
		reason := DownloadMedia(t.Context(), port, "first", record+ext, &out)
		if reason != "" || out.String() != prefix+suffix {
			t.Errorf("%s: %s (%d байт)", ext, reason, out.Len())
		}
	}

	var out bytes.Buffer
	token := "/api/chat/attachment/token-a b.wav"
	if reason := DownloadMedia(t.Context(), port, "first", token, &out); reason != "" ||
		out.String() != samples["wav"] {
		t.Errorf("Вложение: %s", reason)
	}

	for _, file := range []string{
		"missing.wav", "wrong.wav", "too-big.wav", "fake.wav", "broken.wav", "no-mime.wav",
		"../file.wav", "/api/chat/attachment/other/id.wav", "https://example.test/evil.wav", "script.js",
	} {
		out.Reset()
		if reason := DownloadMedia(t.Context(), port, "first", file, &out); reason == "" || out.Len() != 0 {
			t.Errorf("Не отклонён %q: %s", file, reason)
		}
	}
}
