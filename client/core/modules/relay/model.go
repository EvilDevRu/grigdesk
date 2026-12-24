// Package relay ведёт установку через API выбранного GrigDesk.
// SSH, проверка выпуска и изменения на VPS остаются задачей домашней машины.
package relay

import (
	"crypto/rand"
	"encoding/json"
	"net/netip"
	"regexp"
	"slices"
	"strings"
	"unicode/utf16"

	"grigdesk.local/tools/client/core/platform/transport"
)

type Query struct {
	Kind        string
	ID          string
	Revision    int
	Decision    string
	ChallengeID string
	Digest      string
	ServerFp    string
	RelayFp     string
	Fingerprint string
	RelayID     string
	Name        string
	SSH         access
	Public      transport.Address
	UseKey      bool
}

type Reply struct {
	Error    string `json:"error,omitempty"`
	ServerFp string `json:"serverFp,omitempty"`
	Relays   []link `json:"relays,omitempty"`
	Jobs     []job  `json:"jobs,omitempty"`
	Job      *job   `json:"job,omitempty"`
}

type access struct {
	transport.Address
	User string `json:"user"`
}

type input struct {
	RequestID        string            `json:"requestId"`
	ExpectedServerFp string            `json:"expectedServerFp"`
	Mode             string            `json:"mode"`
	Name             string            `json:"name,omitempty"`
	RelayID          string            `json:"relayId,omitempty"`
	SSH              access            `json:"ssh"`
	Public           transport.Address `json:"public"`
	CandidateHost    string            `json:"candidateHost"`
}

type link struct {
	transport.Address
	ID      string `json:"id"`
	Name    string `json:"name"`
	Pin     string `json:"fp"`
	Enabled bool   `json:"enabled"`
	Link    struct {
		State         string `json:"state"`
		Compatibility string `json:"compatibility"`
	} `json:"link"`
	Available bool `json:"available"`
}

type hostKey struct {
	ChallengeID string `json:"challengeId,omitempty"`
	Fingerprint string `json:"fingerprint"`
	Decision    string `json:"decision"`
}

type preview struct {
	Digest   string   `json:"digest"`
	Changes  []string `json:"changes"`
	Artifact struct {
		Version string `json:"version"`
		Digest  string `json:"digest"`
	} `json:"artifact"`
}

type jobError struct {
	Code string `json:"code"`
}

type progress struct {
	Stage string `json:"stage"`
	Bytes int64  `json:"bytes"`
	Total int64  `json:"total"`
}

// Счётчики относятся только к текущей операции, без оценки оставшегося времени.
// Неизвестный шаг оставляет рабочим обычный индикатор по состоянию задания.
func (p progress) matches(state string) bool {
	switch p.Stage {
	case "download", "upload":
		expected := p.Stage == "download" && state == "preflight" ||
			p.Stage == "upload" && state == "installing"
		return expected && p.Bytes >= 0 && p.Bytes <= p.Total && p.Total > 0 && p.Total < 1<<53
	case "unpack":
		return state == "preflight" && p.Bytes == 0 && p.Total == 0
	case "activate":
		return state == "installing" && p.Bytes == 0 && p.Total == 0
	}
	return false
}

type job struct {
	input
	ID                  string    `json:"id"`
	Revision            int       `json:"revision"`
	State               string    `json:"state"`
	HostKey             *hostKey  `json:"hostKey,omitempty"`
	Preview             *preview  `json:"preview,omitempty"`
	Progress            *progress `json:"progress,omitempty"`
	Error               *jobError `json:"error,omitempty"`
	RouteUpdateRequired bool      `json:"routeUpdateRequired,omitempty"`
}

var (
	fpPattern      = regexp.MustCompile(`^[0-9a-f]{64}$`)
	sshFingerprint = regexp.MustCompile(`^SHA256:[a-zA-Z0-9+/]{43}=?$`)
	relayID        = regexp.MustCompile(`^r[0-9a-f]{8,32}$`)
	jobID          = regexp.MustCompile(`^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$`)
	userPattern    = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,32}$`)
	states         = []string{"draft", "awaiting_host_key", "awaiting_credentials", "preflight",
		"awaiting_confirmation", "installing", "verifying", "ready", "awaiting_dns",
		"waiting_vpn", "failed", "interrupted", "recovery_required"}
	changes = []string{
		"install_relay_binary", "create_service_user", "write_private_config", "enable_systemd",
	}
)

// Сервер и редактор Qt считают длину в единицах UTF-16. Для символов
// вне основной плоскости количество рун не совпадает с этим ограничением.
func validName(s string) bool {
	return strings.TrimSpace(s) != "" && len(utf16.Encode([]rune(s))) <= 40 &&
		!strings.ContainsFunc(s, func(r rune) bool {
			return r < ' '
		})
}

// Сетевой адрес устройства ограничен DNS или IPv4. Для SSH сервер
// также допускает IPv6 с отдельным публичным адресом.
func (a access) valid() bool {
	ip, err := netip.ParseAddr(a.Host)
	return userPattern.MatchString(a.User) && (a.Valid() ||
		err == nil && ip.Is6() && ip.Zone() == "" && !ip.IsLoopback() && !ip.IsUnspecified() &&
			a.Port > 0 && a.Port <= 65535)
}

// При восстановлении передаём существующий идентификатор. Владелец
// маршрута и его ключи не создаются повторно при переезде на другой VPS.
func (q Query) setup() (input, string) {
	ssh, public := q.SSH, q.Public
	ssh.Host = strings.TrimSpace(ssh.Host)
	ssh.User = strings.TrimSpace(ssh.User)
	if ssh.User == "" {
		ssh.User = "root"
		if user, host, ok := strings.Cut(ssh.Host, "@"); ok {
			ssh.User, ssh.Host = user, host
		}
	}
	ssh.Host = strings.ToLower(ssh.Host)
	public.Host = strings.ToLower(strings.TrimSpace(public.Host))
	if public.Host == "" {
		public.Host = ssh.Host
	}
	if !ssh.valid() || !public.Valid() {
		return input{}, "relayBadAddress"
	}
	if !fpPattern.MatchString(q.ServerFp) {
		return input{}, "relayNoServer"
	}
	in := input{
		RequestID:        rand.Text(),
		ExpectedServerFp: q.ServerFp,
		Mode:             "setup",
		SSH:              ssh,
		Public:           public,
		CandidateHost:    ssh.Host,
	}
	if q.RelayID != "" {
		if !relayID.MatchString(q.RelayID) {
			return input{}, "invalid"
		}
		in.Mode, in.RelayID = "restore", q.RelayID
	} else {
		in.Name = strings.TrimSpace(q.Name)
		if in.Name == "" {
			in.Name = public.Host[:min(len(public.Host), 40)]
		}
		if !validName(in.Name) {
			return input{}, "relayBadName"
		}
	}
	return in, ""
}

// Неизвестный шаг не блокирует корректное задание. При чтении списка и
// отдельного снимка отбрасываем неподходящие для фазы или неточные счётчики.
func (j *job) checkProgress() {
	if j.Progress != nil && !j.Progress.matches(j.State) {
		j.Progress = nil
	}
}

// Клиент показывает только известные операции. Неожиданное изменение
// состава работ нельзя подтверждать по описанию от другого выпуска.
func (j job) valid() bool {
	if !jobID.MatchString(j.ID) || j.Revision < 1 || !slices.Contains(states, j.State) ||
		j.Mode != "setup" && j.Mode != "restore" || j.RelayID != "" && !relayID.MatchString(j.RelayID) ||
		!j.SSH.valid() || !j.Public.Valid() || !fpPattern.MatchString(j.ExpectedServerFp) {
		return false
	}
	if j.State == "awaiting_host_key" {
		key := j.HostKey
		return key != nil && jobID.MatchString(key.ChallengeID) && sshFingerprint.MatchString(key.Fingerprint) &&
			(key.Decision == "trust_required" || key.Decision == "replace_required")
	}
	if j.State == "awaiting_credentials" {
		return j.HostKey != nil && j.HostKey.ChallengeID == "" &&
			sshFingerprint.MatchString(j.HostKey.Fingerprint)
	}
	if j.State == "awaiting_confirmation" {
		p := j.Preview
		return p != nil && fpPattern.MatchString(p.Digest) && fpPattern.MatchString(p.Artifact.Digest) &&
			transport.ValidName(p.Artifact.Version) && slices.Equal(p.Changes, changes)
	}
	return j.State != "ready" || relayID.MatchString(j.RelayID)
}

// Публичный снимок может прийти в оболочке job. Не передаём в Qt
// остальные поля HTTP-ответа и произвольные сообщения об ошибке.
func decodeJob(data []byte, id string) Reply {
	var envelope struct{ Job json.RawMessage }
	if json.Unmarshal(data, &envelope) != nil {
		return Reply{Error: "invalid"}
	}
	if envelope.Job != nil {
		data = envelope.Job
	}
	var next job
	if json.Unmarshal(data, &next) != nil || !next.valid() || id != "" && next.ID != id {
		return Reply{Error: "invalid"}
	}
	next.checkProgress()
	return Reply{Job: &next}
}
