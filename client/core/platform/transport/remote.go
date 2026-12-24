package transport

import (
	"context"
	"crypto/sha256"
	"crypto/tls"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
)

type Server struct {
	Host string `json:"host"`
	Port int    `json:"port"`
	Pin  string `json:"fp"`
}

type Remote struct {
	endpoint
	id   int
	pin  string
	host string
}

var (
	errFingerprint = errors.New("identityMismatch")
	hostPattern    = regexp.MustCompile(`^[a-z0-9.-]{1,253}$`)
	pinPattern     = regexp.MustCompile(`^[a-f0-9]{64}$`)
)

// Valid применяет одни ограничения к профилю на диске и к новой привязке.
// Полный URL не принимается, схема и пути определены клиентом.
func (s Server) Valid() bool {
	return hostPattern.MatchString(s.Host) && s.Port > 0 && s.Port <= 65535 && pinPattern.MatchString(s.Pin)
}

// Address возвращает один адрес для проверки человеком и для запроса TLS.
// Схема соединения добавляется транспортом и не вводится пользователем.
func (s Server) Address() string {
	return net.JoinHostPort(s.Host, strconv.Itoa(s.Port))
}

// Host возвращает только имя текущей машины для прямых ссылок на стенды.
// После смены удалённого профиля старый номер не подменяем localhost.
func Host(port int) string {
	if port > 0 && Valid(port) {
		return "localhost"
	}
	if remote := active.Load(); port < 0 && remote != nil && remote.id == port {
		return remote.host
	}
	return ""
}

// NewRemote проверяет полный сертификат по пину до передачи кода или данных.
// Самоподписанный сертификат GrigDesk опознаётся по DER, без системных центров доверия.
func NewRemote(id int, s Server, cert tls.Certificate) *Remote {
	return NewRoutedRemote(id, s, cert, nil)
}

// Внешняя сессия знает только пин ретранслятора. Сертификат устройства
// добавляется исключительно к конфигурации внутреннего соединения.
func pinnedTLS(pin string) *tls.Config {
	return &tls.Config{
		MinVersion:         tls.VersionTLS13,
		InsecureSkipVerify: true, // Вместо цепочки доверия обязательна проверка VerifyConnection.
		VerifyConnection: func(state tls.ConnectionState) error {
			if len(state.PeerCertificates) == 0 {
				return errFingerprint
			}
			sum := sha256.Sum256(state.PeerCertificates[0].Raw)
			if hex.EncodeToString(sum[:]) != pin {
				return errFingerprint
			}
			return nil
		},
	}
}

// NewRoutedRemote закрепляет набор адресов за профилем. Смена транспорта
// применяется до отправки HTTP, уже начатая операция заново не исполняется.
func NewRoutedRemote(id int, s Server, cert tls.Certificate, routes *Routes) *Remote {
	if !s.Valid() || id >= 0 || cert.PrivateKey == nil ||
		routes != nil && (!routes.Valid() || routes.Primary(s.Pin) != s) {
		return nil
	}

	settings := pinnedTLS(s.Pin)
	settings.Certificates = []tls.Certificate{cert}
	network := &http.Transport{
		TLSClientConfig:     settings,
		IdleConnTimeout:     30 * time.Second,
		TLSHandshakeTimeout: 5 * time.Second,
	}
	host := s.Host
	if routes != nil {
		network.DialTLSContext = routes.dialer(settings)
		// Внешняя ссылка на стенд не умеет устанавливать туннель.
		// При отсутствии прямого адреса не подставляем туда имя VPS.
		if len(routes.Direct) == 0 {
			host = ""
		}
	}
	client := &http.Client{
		Transport:     network,
		CheckRedirect: noRedirect,
	}
	return &Remote{
		id:   id,
		host: host,
		pin:  s.Pin,
		endpoint: endpoint{
			client: client,
			secure: settings,
			dial:   network.DialTLSContext,
			origin: "https://" + s.Address(),
		},
	}
}

type greeting struct {
	Product string
	Name    string
	Fp      string
	Device  *struct{ ID string }
}

// До привязки и после отзыва сервер может показать публичное приветствие.
// Доступ подтверждает только ответ со сведениями об этом устройстве.
func (r *Remote) Check(ctx context.Context) (string, string) {
	var reply greeting
	if failure := r.exchange(ctx, "", &reply); failure != "" {
		return "", failure
	}
	if reply.Product != "grigdesk" || reply.Fp != r.pin || !ValidName(reply.Name) {
		return "", "identityMismatch"
	}
	if reply.Device == nil || reply.Device.ID == "" {
		return "", "unpaired"
	}
	return reply.Name, ""
}

// ValidName отсекает пустые и слишком длинные имена. Имя сервера
// выводится в Qt как обычный текст, не как подсказка с разметкой.
func ValidName(name string) bool {
	return len(name) <= 512 && strings.TrimSpace(name) != "" && !strings.ContainsAny(name, "\r\n\x00")
}

// Pair используется только после явного подтверждения адреса. Сервер выбирает
// доступ при открытии TLS, поэтому после привязки нужен новый сокет.
func (r *Remote) Pair(ctx context.Context, code string) string {
	if code == "" {
		return "invalidPairing"
	}
	var reply struct {
		Device struct{ ID string }
		Server struct{ Fp string }
	}
	failure := r.exchange(ctx, code, &reply)
	r.client.CloseIdleConnections()
	if failure != "" {
		return failure
	}
	if reply.Device.ID == "" || reply.Server.Fp != r.pin {
		return "identityMismatch"
	}
	return ""
}

// Не передаём сырые сообщения сервера в интерфейс. Неуспешный код
// и блокировка привязки требуют нового действия пользователя.
func (r *Remote) exchange(ctx context.Context, code string, target any) string {
	method, path, mime := "GET", "/api/client/hello", ""
	var body []byte
	if code != "" {
		method, path, mime = "POST", "/api/client/pair", "application/json"
		body, _ = json.Marshal(map[string]string{"code": code})
	}
	res, failure := r.send(ctx, method, path, body, Options{MIME: mime})
	if failure != "" {
		return failure
	}
	defer res.Body.Close()
	if !apiVersion.MatchString(res.Header.Get("X-GrigDesk-Api")) {
		return "incompatible"
	}

	switch res.StatusCode {
	case 401, 403, 409, 429:
		return remoteRefusal(res, code != "")
	case http.StatusOK:
	default:
		return "offline"
	}
	data, failure := readBody(res, 1<<20)
	if failure != "" || json.Unmarshal(data, target) != nil {
		return "invalid"
	}
	return ""
}

// Отозванное устройство сервер узнаёт ещё до передачи запроса в API.
// Новый код нужен только при утрате привязки или истечении срока кода.
func remoteRefusal(res *http.Response, pairing bool) string {
	var result struct{ Error string }
	body, failure := readBody(res, 64<<10)
	if failure != "" || json.Unmarshal(body, &result) != nil {
		return "access"
	}
	switch result.Error {
	case "device_revoked":
		return "revoked"
	case "device_unknown", "unpaired":
		return "unpaired"
	case "connection_limit":
		return "offline"
	case "pair_locked":
		if pairing {
			return "pairLocked"
		}
	case "pair_code_invalid":
		if pairing {
			return "pairExpired"
		}
	}
	return "access"
}
