//go:build linux && !android

package transport

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"golang.org/x/net/websocket"
)

var (
	keyPattern    = regexp.MustCompile(`^[A-Za-z0-9_-]{43}$`)
	cookiePattern = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)
	apiVersion    = regexp.MustCompile(`^0\.[1-9][0-9]*$`)
	session       struct {
		sync.Mutex
		port    int
		cookie  *http.Cookie
		expires time.Time
	}
	transport = http.Client{
		Transport: &http.Transport{IdleConnTimeout: 30 * time.Second},
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
)

// Настройки адреса повторяют shared/desktop/windowKeyPath.ts для Linux.
// Явный, но некорректный путь не разрешает искать ключ в другой установке.
func windowPath(port int) string {
	if path, ok := os.LookupEnv("GRIGDESK_WINDOW_KEY_PATH"); ok {
		if !filepath.IsAbs(path) || filepath.Clean(path) != path {
			return ""
		}
		return path
	}

	root, ok := os.LookupEnv("XDG_RUNTIME_DIR")
	if !ok {
		root = "/run/user/" + strconv.Itoa(os.Getuid())
	}
	if !filepath.IsAbs(root) {
		return ""
	}
	return filepath.Join(root, "grigdesk", "window-key-"+strconv.Itoa(port))
}

// Используем открытый дескриптор приватного каталога на всём пути к файлу.
// Проверки владельца, режима, ссылок и размера соответствуют desktop/src/autoLogin.ts.
func windowKey(port int) string {
	path := windowPath(port)
	if path == "" {
		return ""
	}

	flags := syscall.O_RDONLY | syscall.O_CLOEXEC | syscall.O_NOFOLLOW | syscall.O_NONBLOCK
	dir, err := syscall.Open(filepath.Dir(path), flags|syscall.O_DIRECTORY, 0)
	if err != nil {
		return ""
	}
	defer syscall.Close(dir)

	var st syscall.Stat_t
	if syscall.Fstat(dir, &st) != nil || st.Uid != uint32(os.Getuid()) || st.Mode&07777 != 0700 {
		return ""
	}

	fd, err := syscall.Openat(dir, filepath.Base(path), flags, 0)
	if err != nil {
		return ""
	}
	file := os.NewFile(uintptr(fd), "window-key")
	defer file.Close()
	if syscall.Fstat(fd, &st) != nil || st.Uid != uint32(os.Getuid()) ||
		st.Mode&syscall.S_IFMT != syscall.S_IFREG || st.Mode&07777 != 0600 || st.Nlink != 1 {
		return ""
	}

	data, err := io.ReadAll(io.LimitReader(file, 129))
	key := strings.TrimSpace(string(data))
	if err != nil || len(data) > 128 || !keyPattern.MatchString(key) {
		return ""
	}
	return key
}

// Обмен ключа на короткую сессию сериализован для списка и истории.
// Cookie остаётся в памяти и действует только для явно выбранного порта.
func signIn(ctx context.Context, port int, origin string) (*http.Cookie, string) {
	session.Lock()
	defer session.Unlock()
	if session.port == port && session.cookie != nil && time.Now().Before(session.expires) {
		return session.cookie, ""
	}
	key := windowKey(port)
	if key == "" {
		return nil, "access"
	}

	bounded, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(bounded, "POST", origin+"/api/auth/window-session?short=1", nil)
	if err != nil {
		return nil, "invalid"
	}
	req.Header.Set("X-GrigDesk-Window-Key", key)
	res, err := transport.Do(req)
	if err != nil {
		return nil, "offline"
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, "access"
	}
	if !apiVersion.MatchString(res.Header.Get("X-GrigDesk-Api")) {
		return nil, "invalid"
	}

	cookies := res.Cookies()
	if len(cookies) != 1 {
		return nil, "access"
	}
	c := cookies[0]
	if c.Name != "grigdesk_sid" || !cookiePattern.MatchString(c.Value) || !c.HttpOnly ||
		c.Domain != "" || c.MaxAge <= 0 || c.Path != "/" || c.Secure || c.SameSite != http.SameSiteLaxMode {
		return nil, "access"
	}

	session.cookie = c
	session.port = port
	session.expires = time.Now().Add(time.Duration(min(c.MaxAge, 600)-1) * time.Second)
	return c, ""
}

// Get обращается только к локальному серверу, без прокси и переходов.
// Для чтения действуют общие ограничения размера и сессии.
func Get(ctx context.Context, port int, path string) ([]byte, string) {
	return Request(ctx, port, "GET", path, nil, "")
}

// Все действия проходят через тот же вход, включая загрузку файла и опрос итогов.
// На сетевом сбое запись не повторяется: сервер мог уже принять запрос.
func Request(ctx context.Context, port int, method, path string, body []byte, mime string) ([]byte, string) {
	return Exchange(ctx, port, method, path, body, Options{MIME: mime})
}

// Exchange принимает только предусмотренные транспортом параметры. Поколение
// передаём и при нуле, иначе новая установка трекера могла бы принять старую запись.
func Exchange(
	ctx context.Context, port int, method, path string, body []byte, opts Options,
) ([]byte, string) {
	return send(ctx, port, method, path, body, opts, "", false)
}

// SessionRequest применяет сессионный протокол панели БД. Идентификатор туннеля
// передаётся только в отдельном заголовке, пароль остаётся телом запроса.
func SessionRequest(ctx context.Context, port int, method, path string,
	body []byte, mime, tunnel string) ([]byte, string) {
	if !strings.HasPrefix(path, "/api/db/") && !strings.HasPrefix(path, "/api/ssh/") {
		return nil, "invalid"
	}
	return send(ctx, port, method, path, body, Options{MIME: mime}, tunnel, true)
}

// Один транспорт сохраняет проверку ключа окна, порта и лимита тела.
// Ошибка операции не даёт оснований повторять запись с тем же паролем.
func send(ctx context.Context, port int, method, path string, body []byte,
	opts Options, tunnel string, wantCode bool) ([]byte, string) {
	if port < 1 || port > 65535 {
		return nil, "invalid"
	}

	origin := "http://127.0.0.1:" + strconv.Itoa(port)
	cookie, failure := signIn(ctx, port, origin)
	if failure != "" {
		return nil, failure
	}

	req, err := http.NewRequestWithContext(ctx, method, origin+path, bytes.NewReader(body))
	if err != nil {
		return nil, "invalid"
	}
	if tunnel != "" {
		req.Header.Set("X-GrigDesk-SSH-Session-Id", tunnel)
	}
	if opts.MIME != "" {
		req.Header.Set("Content-Type", opts.MIME)
	}
	if opts.MIME != "" || wantCode && method != "GET" {
		req.Header.Set("Origin", origin)
	}
	if opts.Generation != nil {
		req.Header.Set("X-GrigDesk-Tracker-Generation", strconv.FormatInt(*opts.Generation, 10))
	}
	if opts.Background {
		req.Header.Set("X-GrigDesk-Tracker-Refresh", "background")
	}
	req.AddCookie(cookie)
	res, err := transport.Do(req)
	if err != nil {
		return nil, "offline"
	}
	defer res.Body.Close()
	if !apiVersion.MatchString(res.Header.Get("X-GrigDesk-Api")) {
		return nil, "invalid"
	}

	rawCode := wantCode && res.StatusCode >= 400 && res.StatusCode != 401 && res.StatusCode != 403
	mappedCode := opts.ErrorCodes != nil &&
		res.StatusCode >= 400 && res.StatusCode < 500 && res.StatusCode != 401
	if rawCode || mappedCode {
		var failure struct{ Error string }
		limit := int64(8 << 10)
		if rawCode {
			limit = 16 << 10
		}
		if json.NewDecoder(io.LimitReader(res.Body, limit)).Decode(&failure) == nil && failure.Error != "" {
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
		session.Lock()
		if session.cookie == cookie {
			session.cookie = nil
		}
		session.Unlock()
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

		return nil, "invalid"
	case 200, 201, 202:
		if opts.NoContent {
			return nil, "invalid"
		}
	default:
		return nil, "offline"
	}

	const limit = 8 << 20
	data, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	if err != nil {
		return nil, "offline"
	}
	if len(data) > limit {
		return nil, "oversized"
	}
	return data, ""
}

// OpenEvents открывает поток той же сессии, что используется для запросов JSON.
// Чтение ограничивает подписчик. Отмена контекста закрывает длительное соединение.
func OpenEvents(ctx context.Context, port int) (io.ReadCloser, string) {
	if port < 1 || port > 65535 {
		return nil, "invalid"
	}
	origin := "http://127.0.0.1:" + strconv.Itoa(port)
	cookie, failure := signIn(ctx, port, origin)
	if failure != "" {
		return nil, failure
	}

	req, err := http.NewRequestWithContext(ctx, "GET", origin+"/api/events", nil)
	if err != nil {
		return nil, "invalid"
	}
	req.AddCookie(cookie)
	req.Header.Set("Accept", "text/event-stream")
	res, err := transport.Do(req)
	if err != nil {
		return nil, "offline"
	}
	if res.StatusCode != 200 || !strings.HasPrefix(res.Header.Get("Content-Type"), "text/event-stream") {
		res.Body.Close()
		return nil, "invalid"
	}
	return res.Body, ""
}

// Открываем WebSocket с тем же коротким билетом, что и HTTP. Адрес сервера,
// Origin и cookie определяет клиент. В URL нет ключа окна и реквизитов входа.
func OpenSocket(ctx context.Context, port int, path string) *websocket.Conn {
	if port < 1 || port > 65535 || !strings.HasPrefix(path, "/api/") {
		return nil
	}
	host := "127.0.0.1:" + strconv.Itoa(port)
	origin := "http://" + host
	cookie, failure := signIn(ctx, port, origin)
	if failure != "" {
		return nil
	}

	cfg, err := websocket.NewConfig("ws://"+host+path, origin)
	if err != nil {
		return nil
	}
	cfg.Header.Set("Cookie", cookie.Name+"="+cookie.Value)
	conn, err := cfg.DialContext(ctx)
	if err != nil {
		return nil
	}
	return conn
}
