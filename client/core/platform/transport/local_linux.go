//go:build linux && (!android || grigdesk_probe)

package transport

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"strconv"
	"sync"
	"syscall"
	"time"
)

var (
	cookiePattern = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)
	session       struct {
		sync.Mutex
		port    int
		cookie  *http.Cookie
		expires time.Time
	}
	transport = http.Client{
		Transport:     &http.Transport{IdleConnTimeout: 30 * time.Second},
		CheckRedirect: noRedirect,
	}
)

// Обмен ключа на короткую сессию сериализован для списка и истории.
// Cookie остаётся в памяти и действует только для явно выбранного порта.
func signIn(ctx context.Context, port int, origin string) (*http.Cookie, string) {
	session.Lock()
	defer session.Unlock()
	if session.port == port && session.cookie != nil && time.Now().Before(session.expires) {
		return session.cookie, ""
	}
	if failure := investigate(ctx, origin, nil); failure != "" {
		return nil, failure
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

// Первую проверку выполняем без секрета. Только явный отказ TCP разрешает
// запросить старт службы. Занятый порт и тайм-аут не равнозначны остановке.
func investigate(ctx context.Context, origin string, cookie *http.Cookie) string {
	timeout := 2 * time.Second
	// Для уже установленной сессии используем весь бюджет фоновой проверки.
	// Первый запрос к неизвестному порту сохраняет короткий срок без ключа.
	if cookie != nil {
		timeout = 5 * time.Second
	}
	bounded, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(bounded, "GET", origin+"/api/auth/state", nil)
	if err != nil {
		return "invalid"
	}
	if cookie != nil {
		req.AddCookie(cookie)
	}

	res, err := transport.Do(req)
	if errors.Is(err, syscall.ECONNREFUSED) {
		return "refused"
	}
	if err != nil {
		return "offline"
	}
	defer res.Body.Close()
	var state struct {
		Method        string
		Configured    *bool
		Authenticated *bool
	}
	body, failure := readBody(res, 64<<10)
	if failure == "offline" {
		return failure
	}
	if res.StatusCode != http.StatusOK || failure != "" || json.Unmarshal(body, &state) != nil ||
		state.Method != "window-key" || state.Configured == nil || state.Authenticated == nil {
		return "portConflict"
	}
	if !apiVersion.MatchString(res.Header.Get("X-GrigDesk-Api")) {
		return "incompatible"
	}
	if !*state.Configured || (cookie != nil && !*state.Authenticated) {
		return "access"
	}
	return ""
}

// В пробной сборке проверяем принадлежность процесса службе до любого обращения,
// включая повторное чтение с ещё действующей сессией.
func local(ctx context.Context, port int) (endpoint, string) {
	if failure := localAvailability(port); failure != "" {
		return endpoint{}, failure
	}

	address := "http://127.0.0.1:" + strconv.Itoa(port)
	cookie, failure := signIn(ctx, port, address)
	return endpoint{origin: address, cookie: cookie, client: &transport}, failure
}

// Запоздалый отказ одного запроса не должен сбрасывать новую сессию,
// которую успела открыть другая очередь после того же обрыва.
func forget(cookie *http.Cookie) {
	session.Lock()
	defer session.Unlock()
	if session.cookie == cookie {
		session.cookie = nil
	}
}

// CheckLocal проверяет действительность сессии, в том числе после перезапуска.
// Повтор разрешён только для проверки входа, ни одна запись не отправляется заново.
func CheckLocal(ctx context.Context, port int) string {
	for attempt := 0; attempt < 2; attempt++ {
		e, failure := local(ctx, port)
		if failure != "" {
			return failure
		}

		failure = investigate(ctx, e.origin, e.cookie)
		if failure == "" {
			return ""
		}
		forget(e.cookie)
		if failure != "access" {
			return failure
		}
	}
	return "access"
}
