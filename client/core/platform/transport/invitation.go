package transport

import (
	"encoding/base64"
	"encoding/json"
	"net"
	"net/netip"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"
)

const InvitationPrefix = "GRIGDESK:PHONE:2:"

type Address struct {
	Host string `json:"host"`
	Port int    `json:"port"`
}

type Relay struct {
	Address
	ID       string `json:"id"`
	Name     string `json:"name"`
	Pin      string `json:"fp"`
	Protocol int    `json:"protocol"`
	Token    string `json:"token"`
}

type Routes struct {
	Direct []Address `json:"direct"`
	Relay  *Relay    `json:"relay,omitempty"`
}

type Invitation struct {
	Routes
	Version int `json:"v"`
	Server  struct {
		Name string `json:"name"`
		Fp   string `json:"fp"`
	} `json:"server"`
	Pair struct {
		Code string `json:"code"`
		Exp  int64  `json:"exp"`
	} `json:"pair"`
}

var (
	numericHost = regexp.MustCompile(`^[0-9.]+$`)
	dnsLabel    = regexp.MustCompile(`^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$`)
)

// Valid отражает ограничения адреса из shared/client/phonePairing.ts.
// Локальный адрес устройства и URL со встроенными реквизитами здесь недопустимы.
func (a Address) Valid() bool {
	if a.Port < 1 || a.Port > 65535 || !hostPattern.MatchString(a.Host) ||
		a.Host == "localhost" || strings.HasSuffix(a.Host, ".localhost") {
		return false
	}
	if numericHost.MatchString(a.Host) {
		ip, err := netip.ParseAddr(a.Host)
		return err == nil && ip.Is4() && ip.As4()[0] > 0 && !ip.IsLoopback() && ip.As4()[0] < 224
	}
	for part := range strings.SplitSeq(a.Host, ".") {
		if !dnsLabel.MatchString(part) {
			return false
		}
	}
	return true
}

func (a Address) String() string {
	return net.JoinHostPort(a.Host, strconv.Itoa(a.Port))
}

// Код и ключ маршрута имеют разную фиксированную длину. Повторное
// кодирование отсеивает переносы строк, которые обычный декодер пропускает.
func validSecret(value string, length int) bool {
	raw, err := base64.RawURLEncoding.Strict().DecodeString(value)
	return err == nil && len(raw) == length && base64.RawURLEncoding.EncodeToString(raw) == value
}

// Valid проверяет маршруты целиком до обращения к сети, в том числе
// резервный путь, даже если на этой машине доступно прямое соединение.
func (r Routes) Valid() bool {
	if r.Direct == nil || len(r.Direct) > 8 || len(r.Direct) == 0 && r.Relay == nil {
		return false
	}
	for _, addr := range r.Direct {
		if !addr.Valid() {
			return false
		}
	}
	v := r.Relay
	return v == nil || v.Valid() && v.Protocol == 2 && ValidName(v.ID) && ValidName(v.Name) &&
		pinPattern.MatchString(v.Pin) && validSecret(v.Token, 32)
}

// Primary нужен для имени машины и HTTP Origin. Внутренний TLS всегда
// сверяется с домашней машиной, включая случай без прямого адреса.
func (r Routes) Primary(pin string) Server {
	var addr Address
	if len(r.Direct) > 0 {
		addr = r.Direct[0]
	} else if r.Relay != nil {
		addr = r.Relay.Address
	}
	return Server{Host: addr.Host, Port: addr.Port, Pin: pin}
}

// DecodeInvitation разбирает приглашение v2 независимо от типа устройства.
// Дедлайн сверяется отдельно при показе и повторно при подтверждении.
func DecodeInvitation(text string) (Invitation, bool) {
	encoded, ok := strings.CutPrefix(text, InvitationPrefix)
	if !ok || len(text) > 4096 {
		return Invitation{}, false
	}
	raw, err := base64.RawURLEncoding.Strict().DecodeString(encoded)
	var invite Invitation
	if err != nil || base64.RawURLEncoding.EncodeToString(raw) != encoded || !utf8.Valid(raw) ||
		json.Unmarshal(raw, &invite) != nil || invite.Version != 2 || !ValidName(invite.Server.Name) ||
		!pinPattern.MatchString(invite.Server.Fp) || !invite.Valid() || !validSecret(invite.Pair.Code, 24) ||
		invite.Pair.Exp == 0 {
		return Invitation{}, false
	}
	return invite, true
}
