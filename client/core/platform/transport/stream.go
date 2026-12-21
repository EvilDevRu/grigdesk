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
	e, reason := destination(ctx, port)
	if reason == "refused" {
		return "", "offline"
	}
	if reason != "" {
		return "", reason
	}

	res, reason := e.send(ctx, "GET", path, nil, Options{})
	if reason != "" {
		return "", reason
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusUnauthorized || res.StatusCode == http.StatusForbidden {
		return "", "access"
	}
	if res.StatusCode == http.StatusNotFound || res.StatusCode == http.StatusGone {
		return "", "expired"
	}
	media, _, err := mime.ParseMediaType(res.Header.Get("Content-Type"))
	if err != nil || !slices.Contains(allowed, media) || res.StatusCode != http.StatusOK ||
		!apiVersion.MatchString(res.Header.Get("X-GrigDesk-Api")) || size < 1 ||
		res.ContentLength >= 0 && res.ContentLength != size {
		return "", "invalid"
	}

	n, err := io.Copy(out, io.LimitReader(res.Body, size+1))
	if err != nil || n != size {
		return "", "incompleteDownload"
	}
	return media, ""
}
