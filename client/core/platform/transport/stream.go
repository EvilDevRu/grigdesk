package transport

import (
	"context"
	"io"
	"mime"
	"net/http"
	"slices"
)

// Stream передаёт один проверенный бинарный ответ без посредничества JSON.
// Размер берётся из карточки, верхнюю границу и список типов задаёт модуль.
// Отказ в TCP-соединении означает недоступность сервера, как и в Exchange.
func Stream(ctx context.Context, port int, path string, out io.Writer,
	size int64, allowed ...string) (string, string) {
	var media string
	reason := Binary(ctx, port, path, nil, func(kind string, length int64, input io.Reader) string {
		if !slices.Contains(allowed, kind) || size < 1 || length >= 0 && length != size {
			return "invalid"
		}

		n, err := io.Copy(out, io.LimitReader(input, size+1))
		if err != nil || n != size {
			return "incompleteDownload"
		}
		media = kind
		return ""
	})
	return media, reason
}

// Binary предоставляет модулю проверенный поток только на время вызова.
// Для запроса с закрытым путём используем JSON вместо параметров адреса.
func Binary(ctx context.Context, port int, path string, body []byte,
	consume func(string, int64, io.Reader) string) string {
	e, reason := destination(ctx, port)
	if reason == "refused" {
		return "offline"
	}
	if reason != "" {
		return reason
	}

	method := "GET"
	var opts Options
	if body != nil {
		method = "POST"
		opts.MIME = "application/json"
	}
	res, reason := e.send(ctx, method, path, body, opts)
	if reason != "" {
		return reason
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusUnauthorized || res.StatusCode == http.StatusForbidden {
		return "access"
	}
	if res.StatusCode == http.StatusNotFound || res.StatusCode == http.StatusGone {
		return "expired"
	}
	media, _, err := mime.ParseMediaType(res.Header.Get("Content-Type"))
	if err != nil || res.StatusCode != http.StatusOK ||
		!apiVersion.MatchString(res.Header.Get("X-GrigDesk-Api")) {
		return "invalid"
	}

	return consume(media, res.ContentLength, res.Body)
}
