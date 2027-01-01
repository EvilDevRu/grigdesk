// Package transport выполняет запросы разделов только в рамках выбранного подключения.
// Локальное окно использует короткую сессию, удалённое устройство — взаимный TLS.
package transport

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync/atomic"

	"golang.org/x/net/websocket"
)

var (
	apiVersion = regexp.MustCompile(`^0\.[1-9][0-9]*$`)
	active     atomic.Pointer[Remote]
)

type endpoint struct {
	origin string
	client *http.Client
	cookie *http.Cookie
	secure *tls.Config
	dial   func(context.Context, string, string) (net.Conn, error)
}

func noRedirect(*http.Request, []*http.Request) error {
	return http.ErrUseLastResponse
}

// Select публикует только проверенный транспорт. Отложенное чтение со старым
// номером не получит доступ к другому компьютеру после переключения.
func Select(remote *Remote) {
	previous := active.Swap(remote)
	if previous != nil && previous != remote {
		previous.client.CloseIdleConnections()
	}
}

// Valid различает локальные порты, явный пример и непрозрачный номер
// подтверждённого удалённого профиля. Номера профилей всегда отрицательны.
func Valid(port int) bool {
	if port >= 0 {
		return port <= 65535
	}
	remote := active.Load()
	return remote != nil && remote.id == port
}

// В адрес локальной сессии никогда не подставляется хост удалённого профиля.
// Сертификат удалённой машины не используется при входе на этом компьютере.
func destination(ctx context.Context, port int) (endpoint, string) {
	if port > 0 && port <= 65535 {
		return local(ctx, port)
	}
	if remote := active.Load(); port < 0 && remote != nil && remote.id == port {
		return remote.endpoint, ""
	}
	return endpoint{}, "invalid"
}

// Адрес собирается из проверенного origin и пути модуля. Перенаправления
// запрещены также для потока событий, отправка записи не повторяется.
func (e endpoint) send(ctx context.Context, method, path string,
	body []byte, opts Options) (*http.Response, string) {
	return e.sendReader(ctx, method, path, bytes.NewReader(body), opts)
}

// Потоковая загрузка пользуется теми же правилами авторизации и отмены, что JSON.
// Тело записи не буферизуем и не перематываем для повторной отправки.
func (e endpoint) sendReader(ctx context.Context, method, path string,
	body io.Reader, opts Options) (*http.Response, string) {
	req, err := http.NewRequestWithContext(ctx, method, e.origin+path, body)
	if err != nil || !strings.HasPrefix(path, "/api/") {
		return nil, "invalid"
	}
	if opts.tunnel != "" {
		req.Header.Set("X-GrigDesk-SSH-Session-Id", opts.tunnel)
	}
	if opts.MIME != "" {
		req.Header.Set("Content-Type", opts.MIME)
	}
	// У DELETE без тела нет Content-Type, но это такая же запись из окна.
	if path != "/api/client/pair" && (opts.MIME != "" || method == http.MethodDelete ||
		opts.session && method != "GET") {
		req.Header.Set("Origin", e.origin)
	}
	if opts.Generation != nil {
		req.Header.Set("X-GrigDesk-Tracker-Generation", strconv.FormatInt(*opts.Generation, 10))
	}
	if opts.Background {
		req.Header.Set("X-GrigDesk-Tracker-Refresh", "background")
	}
	if path == "/api/events" {
		req.Header.Set("Accept", "text/event-stream")
	} else if opts.Accept != "" {
		req.Header.Set("Accept", opts.Accept)
	}
	if e.cookie != nil {
		req.AddCookie(e.cookie)
	}

	res, err := e.client.Do(req)
	if errors.Is(err, errRelayIdentity) {
		return nil, "relayIdentity"
	}
	if errors.Is(err, errRelayRefused) {
		return nil, "relayRefused"
	}
	if errors.Is(err, errFingerprint) {
		return nil, "identityMismatch"
	}
	if err != nil {
		return nil, "offline"
	}
	if e.cookie != nil && (res.StatusCode == 401 || res.StatusCode == 403) {
		forget(e.cookie)
	}
	return res, ""
}

// Get читает JSON через тот же вход, что и запись.
// Срок запроса определяет владелец операции.
func Get(ctx context.Context, port int, path string) ([]byte, string) {
	return Request(ctx, port, "GET", path, nil, "")
}

// Raster использует ту же авторизацию, проверку версии и политику перенаправлений,
// что и JSON. Больший лимит разрешён только для подтверждённого типа картинки.
func Raster(ctx context.Context, port int, path string) ([]byte, string) {
	return Exchange(ctx, port, "GET", path, nil, Options{raster: true})
}

// Все действия проходят через тот же вход, включая загрузку файла и опрос итогов.
// На сетевом сбое запись не повторяется: сервер мог уже принять запрос.
func Request(ctx context.Context, port int, method, path string, body []byte, mime string) ([]byte, string) {
	return Exchange(ctx, port, method, path, body, Options{MIME: mime})
}

// SessionRequest применяет сессионный протокол панели БД. Идентификатор туннеля
// передаётся только в отдельном заголовке, пароль остаётся телом запроса.
func SessionRequest(ctx context.Context, port int, method, path string,
	body []byte, mime, tunnel string) ([]byte, string) {
	if !strings.HasPrefix(path, "/api/db/") && !strings.HasPrefix(path, "/api/ssh/") {
		return nil, "invalid"
	}
	return Exchange(ctx, port, method, path, body, Options{
		MIME:    mime,
		tunnel:  tunnel,
		session: true,
	})
}

// Exchange принимает только предусмотренные транспортом параметры. Поколение
// передаём и при нуле, иначе новая установка трекера могла бы принять старую запись.
func Exchange(
	ctx context.Context, port int, method, path string, body []byte, opts Options,
) ([]byte, string) {
	return ExchangeReader(ctx, port, method, path, bytes.NewReader(body), opts)
}

// ExchangeReader позволяет отправить большой файл с диска в один проход.
// Ограничение на распакованный ответ действует независимо от размера тела запроса.
func ExchangeReader(
	ctx context.Context, port int, method, path string, body io.Reader, opts Options,
) ([]byte, string) {
	e, failure := destination(ctx, port)
	if failure == "refused" {
		return nil, "offline"
	}
	if failure != "" {
		return nil, failure
	}
	return e.exchange(ctx, method, path, body, opts)
}

// ReadOnce принадлежит отдельному фоновому чтению. У него нет права
// менять транспорт окна или занимать соединения после завершения работы.
func (r *Remote) ReadOnce(ctx context.Context, path string, limit int64) ([]byte, string) {
	defer r.client.CloseIdleConnections()
	if _, failure := r.Check(ctx); failure != "" {
		return nil, failure
	}
	return r.endpoint.exchange(ctx, http.MethodGet, path, http.NoBody, Options{Limit: limit})
}

// Одинаково проверяем версию и отказы сервера для активного окна
// и чтений, которым принадлежит независимое подключение.
func (e endpoint) exchange(
	ctx context.Context, method, path string, body io.Reader, opts Options,
) ([]byte, string) {
	res, failure := e.sendReader(ctx, method, path, body, opts)
	if failure != "" {
		return nil, failure
	}
	defer res.Body.Close()
	if !apiVersion.MatchString(res.Header.Get("X-GrigDesk-Api")) {
		return nil, "invalid"
	}

	rawCode := opts.session && res.StatusCode >= 400 && res.StatusCode != 401 && res.StatusCode != 403
	mappedCode := opts.ErrorCodes != nil &&
		res.StatusCode >= 400 && (res.StatusCode < 500 || opts.MapServerErrors) && res.StatusCode != 401
	declared := opts.Problem != nil && res.StatusCode >= 400 && res.StatusCode != 401
	if rawCode || mappedCode || declared {
		var failure Problem
		if declared {
			// Код берём из HTTP даже при пустом теле. Отсутствие маршрута
			// и смена поколения для обычных вызовов оба означают expired.
			*opts.Problem = Problem{StatusCode: res.StatusCode}
		}
		limit := int64(8 << 10)
		if rawCode {
			limit = 16 << 10
		}
		if json.NewDecoder(io.LimitReader(res.Body, limit)).Decode(&failure) == nil && failure.Error != "" {
			if declared {
				opts.Problem.Error = failure.Error
				opts.Problem.Message = failure.Message
				opts.Problem.SHA256 = failure.SHA256
			}
			if rawCode {
				return nil, "api:" + failure.Error
			}
			if reason := opts.ErrorCodes[failure.Error]; reason != "" {
				return nil, reason
			}
		}
	}
	switch res.StatusCode {
	case 401, 403:
		return nil, "access"
	case 404, 409, 410:
		return nil, "expired"
	case 400, 422:
		return nil, "rejected"
	case 413:
		return nil, "largeFile"
	case http.StatusNoContent:
		if method == http.MethodDelete && opts.NoContent {
			return nil, ""
		}

		return nil, "offline"
	case 200, 201, 202:
		if opts.NoContent {
			return nil, "invalid"
		}
	default:
		return nil, "offline"
	}
	if opts.raster {
		return readRaster(res)
	}
	limit := int64(8 << 20)
	if opts.Limit > 0 {
		limit = opts.Limit
	}
	return readBody(res, limit)
}

// Проверяем объявленный тип до чтения и сверяем с началом тела. SVG, текст
// ошибки и произвольный бинарный файл не передаются декодерам изображений.
func readRaster(res *http.Response) ([]byte, string) {
	kind, _, _ := strings.Cut(res.Header.Get("Content-Type"), ";")
	switch kind {
	case "image/png", "image/jpeg", "image/gif", "image/webp":
	default:
		return nil, "invalid"
	}

	data, failure := readBody(res, 10_000_000)
	if failure != "" {
		return nil, failure
	}
	if http.DetectContentType(data) != kind {
		return nil, "invalid"
	}
	return data, ""
}

// Лимит относится к распакованному содержимому. Один дополнительный байт
// отличает точное попадание в лимит от усечённого ответа.
func readBody(res *http.Response, limit int64) ([]byte, string) {
	data, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	if err != nil {
		return nil, "offline"
	}
	if int64(len(data)) > limit {
		return nil, "oversized"
	}
	return data, ""
}

// OpenEvents использует тот же вход, что и обычные запросы. Сервер отдаёт
// поток без JSON-заголовка версии API. Отмена контекста закрывает чтение.
func OpenEvents(ctx context.Context, port int) (io.ReadCloser, string) {
	e, failure := destination(ctx, port)
	if failure != "" {
		return nil, failure
	}
	res, failure := e.send(ctx, "GET", "/api/events", nil, Options{})
	if failure != "" {
		return nil, failure
	}
	if res.StatusCode != 200 || !strings.HasPrefix(res.Header.Get("Content-Type"), "text/event-stream") {
		res.Body.Close()
		return nil, "invalid"
	}
	return res.Body, ""
}

// OpenSocket использует тот же сервер и привязку, что и запросы панели.
// В удалённом режиме обязательна проверка сертификата, локальная cookie не передаётся.
func OpenSocket(ctx context.Context, port int, path string) *websocket.Conn {
	if !strings.HasPrefix(path, "/api/") {
		return nil
	}
	e, failure := destination(ctx, port)
	if failure != "" {
		return nil
	}

	url := "ws" + strings.TrimPrefix(e.origin, "http") + path
	cfg, err := websocket.NewConfig(url, e.origin)
	if err != nil {
		return nil
	}
	if e.dial != nil {
		return e.routedSocket(ctx, cfg)
	}
	if e.secure != nil {
		cfg.TlsConfig = e.secure.Clone()
	} else if e.cookie != nil {
		cfg.Header.Set("Cookie", e.cookie.Name+"="+e.cookie.Value)
	} else {
		return nil
	}
	conn, err := cfg.DialContext(ctx)
	if err != nil {
		return nil
	}
	return conn
}
