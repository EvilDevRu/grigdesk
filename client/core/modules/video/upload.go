package video

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"mime/multipart"
	"strings"
	"time"

	"grigdesk.local/tools/client/core/platform/transport"
)

// Поток файла заканчивается ровно на размере при выборе. При усечении
// записи не выдаём закрывающую границу multipart, иначе сервер примет обрывок.
type recording struct {
	file io.Reader
	left int64
}

// Ограничение относится к данным файла, а не к завершающей границе.
// Последнее чтение может вернуть и данные, и EOF одновременно.
func (r *recording) Read(p []byte) (int, error) {
	if r.left == 0 {
		return 0, io.EOF
	}
	n, err := r.file.Read(p[:min(int64(len(p)), r.left)])
	r.left -= int64(n)
	if err == io.EOF && r.left > 0 {
		return n, io.ErrUnexpectedEOF
	}
	return n, err
}

// Upload отправляет единственный выбранный файл. В памяти только заголовки
// и буфер транспорта, а крупная запись читается по мере передачи в сеть.
func Upload(ctx context.Context, port int, name string, file io.Reader, size int64) Page {
	if port == 0 || file == nil || size <= 0 || name == "" || strings.ContainsAny(name, "/\\\r\n\x00") {
		return Page{Error: "badFile"}
	}
	if size > 3<<30 {
		return Page{Error: "videoLarge"}
	}

	var buf bytes.Buffer
	w := multipart.NewWriter(&buf)
	if _, err := w.CreateFormFile("file", name); err != nil {
		return Page{Error: "badFile"}
	}
	start := buf.Len()
	if w.Close() != nil {
		return Page{Error: "badFile"}
	}
	part := &recording{
		file: file,
		left: size,
	}
	stream := io.MultiReader(bytes.NewReader(buf.Bytes()[:start]), part, bytes.NewReader(buf.Bytes()[start:]))
	bounded, cancel := context.WithTimeout(ctx, 90*time.Minute)
	defer cancel()
	opts := transport.Options{
		MIME:       w.FormDataContentType(),
		ErrorCodes: failures,
	}
	raw, failure := transport.ExchangeReader(bounded, port, "POST", "/api/media/upload", stream, opts)
	if failure == "largeFile" {
		return Page{Error: "videoLarge"}
	}
	if failure != "" {
		return Page{Error: failure}
	}
	var saved struct{ JobID string }
	if json.Unmarshal(raw, &saved) != nil || !jobID.MatchString(saved.JobID) {
		return Page{Error: "invalid"}
	}
	return Page{JobID: saved.JobID}
}
