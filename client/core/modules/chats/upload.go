package chats

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"grigdesk.local/tools/client/core/internal/chat"
	"grigdesk.local/tools/client/core/platform/transport"
)

// Демо показывает только подпись. Чтение содержимого файла происходит исключительно
// в локальном режиме и только после явной отправки из формы.
func fileName(value string) string {
	u, err := url.Parse(value)
	if err != nil {
		return ""
	}
	return filepath.Base(u.Path)
}

// Сетевые URL и специальные файлы не являются вложениями. Ограничиваем размер перед
// открытием и повторно при чтении, если файл успели дописать во время отправки.
func upload(ctx context.Context, port int, value string) (chat.Attachment, string) {
	u, err := url.Parse(value)
	if err != nil || u.Scheme != "file" || u.Host != "" || !filepath.IsAbs(u.Path) {
		return chat.Attachment{}, "badFile"
	}
	name := fileName(value)
	info, err := os.Lstat(u.Path)
	if err != nil || !info.Mode().IsRegular() || strings.ContainsAny(name, "\r\n") {
		return chat.Attachment{}, "badFile"
	}
	const limit = 16 << 20
	if info.Size() > limit {
		return chat.Attachment{}, "largeFile"
	}
	file, err := os.Open(u.Path)
	if err != nil {
		return chat.Attachment{}, "badFile"
	}
	defer file.Close()
	opened, err := file.Stat()
	if err != nil || !os.SameFile(info, opened) {
		return chat.Attachment{}, "badFile"
	}

	var buf bytes.Buffer
	w := multipart.NewWriter(&buf)
	part, err := w.CreateFormFile("file", name)
	if err != nil {
		return chat.Attachment{}, "badFile"
	}
	n, err := io.Copy(part, io.LimitReader(file, limit+1))
	if err != nil || n > limit || w.Close() != nil {
		return chat.Attachment{}, "badFile"
	}

	raw, failure := transport.Request(ctx, port, "POST", "/api/chat/upload",
		buf.Bytes(), w.FormDataContentType())
	if failure != "" {
		return chat.Attachment{}, failure
	}
	var saved chat.Attachment
	if json.Unmarshal(raw, &saved) != nil || saved.File == "" || filepath.Base(saved.File) != saved.File {
		return chat.Attachment{}, "invalid"
	}
	saved.Name = name
	return saved, ""
}

// Ограничение относится к одной части записи. Пустая строка означает паузу,
// её отличаем от отсутствия ответа и даём окну запросить следующую часть.
func transcribe(ctx context.Context, port int, pcm []byte) Page {
	if port == 0 || len(pcm) < 3200 || len(pcm) > 2<<20 || len(pcm)%2 != 0 {
		return Page{Error: "noAudio"}
	}

	var buf bytes.Buffer
	w := multipart.NewWriter(&buf)
	part, err := w.CreateFormFile("file", "dictation.wav")
	if err != nil {
		return Page{Error: "invalid"}
	}
	header := struct {
		RIFF     [4]byte
		Size     uint32
		Format   [8]byte
		Length   uint32
		Type     uint16
		Channels uint16
		Rate     uint32
		Bytes    uint32
		Align    uint16
		Bits     uint16
		Data     [4]byte
		Samples  uint32
	}{
		RIFF:     [4]byte([]byte("RIFF")),
		Size:     uint32(36 + len(pcm)),
		Format:   [8]byte([]byte("WAVEfmt ")),
		Length:   16,
		Type:     1,
		Channels: 1,
		Rate:     16000,
		Bytes:    32000,
		Align:    2,
		Bits:     16,
		Data:     [4]byte([]byte("data")),
		Samples:  uint32(len(pcm)),
	}
	if binary.Write(part, binary.LittleEndian, header) != nil {
		return Page{Error: "invalid"}
	}
	if _, err := part.Write(pcm); err != nil || w.Close() != nil {
		return Page{Error: "invalid"}
	}

	path := "/api/chat/transcribe"
	raw, failure := transport.Exchange(ctx, port, "POST", path, buf.Bytes(), transport.Options{
		MIME:       w.FormDataContentType(),
		ErrorCodes: map[string]string{"speech_model_missing": "speechModelMissing"},
	})
	if failure == "speechModelMissing" {
		return Page{Error: failure}
	}

	var result struct{ Text *string }
	if failure != "" || json.Unmarshal(raw, &result) != nil || result.Text == nil {
		return Page{Error: "speechUnavailable"}
	}
	return Page{Details: strings.TrimSpace(*result.Text)}
}
