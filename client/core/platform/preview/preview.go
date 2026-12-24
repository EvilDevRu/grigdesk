// Package preview показывает одиночный HTML-макет в браузере устройства.
// У макета нет ни origin сервера GrigDesk, ни доступа к файлам клиента.
package preview

import (
	"crypto/rand"
	"html"
	"io"
	"net"
	"net/http"
	"sync"
	"sync/atomic"
	"time"
)

const policy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
	"img-src data: blob:; media-src data: blob:; font-src data:; " +
	"base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

const shell = "<!doctype html><meta charset=utf-8><title>GrigDesk</title>" +
	"<meta name=viewport content=\"width=device-width, initial-scale=1\">" +
	"<style>iframe { position:fixed; inset:0; width:100%; height:100%; border:0 }</style>" +
	"<iframe sandbox=\"allow-scripts\" referrerpolicy=\"no-referrer\" srcdoc=\""

var current struct {
	sync.Mutex
	server *http.Server
}

// Open выдаёт случайный адрес в loopback на минуту. Новый запрос отзывает
// предыдущую неоткрытую ссылку, закрытие клиента освобождает сокет и HTML.
func Open(content string) (string, error) {
	current.Lock()
	defer current.Unlock()
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return "", err
	}
	if current.server != nil {
		current.server.Close()
	}

	host := listener.Addr().String()
	token := "/" + rand.Text()
	server := &http.Server{
		ReadTimeout:    3 * time.Second,
		WriteTimeout:   10 * time.Second,
		MaxHeaderBytes: 16 * 1024,
	}
	var consumed atomic.Bool
	server.SetKeepAlivesEnabled(false)
	server.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if r.Method != "GET" || r.Host != host || r.RequestURI != token || consumed.Swap(true) {
			http.NotFound(w, r)
			return
		}
		defer listener.Close()
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Content-Security-Policy", policy)
		w.Header().Set("Cross-Origin-Opener-Policy", "same-origin")
		io.WriteString(w, shell+html.EscapeString(content)+"\"></iframe>")
	})

	current.server = server
	go func() {
		timer := time.AfterFunc(time.Minute, func() { server.Close() })
		server.Serve(listener)
		timer.Stop()
		current.Lock()
		defer current.Unlock()
		if current.server == server {
			current.server = nil
		}
	}()
	return "http://" + host + token, nil
}
