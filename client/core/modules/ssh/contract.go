// Package ssh описывает профили и сессии терминала человека.
// Доступ агентов и режим подтверждения принадлежат конкретной живой сессии.
package ssh

import (
	"regexp"
	"strings"
	"time"
	"unicode"
)

type Target struct {
	Project string `json:"projectId"`
	Label   string `json:"label"`
	Role    string `json:"role"`
	Host    string `json:"host"`
	Port    int    `json:"port"`
	User    string `json:"user"`
}

type Profile struct {
	ID string `json:"id"`
	Target
}

type Session struct {
	ID         string `json:"id"`
	Connection string `json:"connectionId"`
	Target
	Allowed     *bool     `json:"agentAllowed"`
	AutoApprove *bool     `json:"agentAutoApprove,omitempty"`
	Generation  int       `json:"generation"`
	Opened      time.Time `json:"openedAt"`
}

type HostKey struct {
	Host        string `json:"host"`
	Port        int    `json:"port"`
	Algorithm   string `json:"algorithm"`
	Fingerprint string `json:"fingerprint"`
}

type Check struct {
	Status    string   `json:"status"`
	Decision  string   `json:"decision"`
	Challenge string   `json:"challengeId,omitempty"`
	Previous  *HostKey `json:"previous,omitempty"`
	Current   HostKey  `json:"current"`
}

type Directory struct {
	Profiles []Profile `json:"connections"`
	Sessions []Session `json:"sessions"`
}

type Reply struct {
	Error     string     `json:"error,omitempty"`
	Directory *Directory `json:"directory,omitempty"`
	Check     *Check     `json:"check,omitempty"`
	Session   *Session   `json:"session,omitempty"`
	Profile   *Profile   `json:"profile,omitempty"`
}

type Query struct {
	Kind        string
	ID          string
	Generation  int
	AutoApprove *bool
	Profile     Profile
	Check       Check
}

var validID = regexp.MustCompile(`^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,127}$`)

// Не пропускаем пустые реквизиты и управляющие символы, способные
// нарушить показ адреса или изменить направление текста в подтверждении.
func visible(value string) bool {
	bad := func(r rune) bool {
		return unicode.IsControl(r) || unicode.In(r, unicode.Cf, unicode.Zl, unicode.Zp)
	}
	return len(value) <= 1024 && strings.TrimSpace(value) != "" && strings.IndexFunc(value, bad) == -1
}

func (t Target) valid() bool {
	return t.Port > 0 && t.Port <= 65535 && visible(t.Project) && visible(t.Label) &&
		visible(t.Role) && visible(t.Host) && visible(t.User)
}

func (p Profile) valid() bool {
	return validID.MatchString(p.ID) && p.Target.valid()
}

// У прежнего сервера нет второго переключателя. Новый сервер может
// отключить подтверждения только для сессии с выданным доступом.
func (s Session) valid() bool {
	return validID.MatchString(s.ID) && validID.MatchString(s.Connection) &&
		s.Target.valid() && s.Generation > 0 && s.Allowed != nil && !s.Opened.IsZero() &&
		(*s.Allowed || s.AutoApprove == nil || !*s.AutoApprove)
}

func (k HostKey) matches(p Profile) bool {
	return strings.EqualFold(k.Host, p.Host) && k.Port == p.Port &&
		visible(k.Algorithm) && visible(k.Fingerprint)
}

// Ожидаем согласованную пару статуса и действия, привязанную к адресу.
// Неизвестный ответ никогда не открывает поле ввода пароля.
func (c Check) valid(p Profile) bool {
	if !p.valid() || !c.Current.matches(p) {
		return false
	}
	switch c.Status {
	case "trusted":
		return c.Decision == "accepted" && c.Challenge == "" && c.Previous == nil
	case "unknown":
		return c.Decision == "trust_required" && validID.MatchString(c.Challenge) && c.Previous == nil
	case "changed":
		return c.Decision == "replace_required" && validID.MatchString(c.Challenge) &&
			c.Previous != nil && c.Previous.matches(p) && (c.Previous.Fingerprint != c.Current.Fingerprint ||
			c.Previous.Algorithm != c.Current.Algorithm)
	}
	return false
}

// Не смешиваем отсутствующий список с пустым. Повторы идентификаторов
// неоднозначны даже при одинаковых отображаемых именах серверов.
func (d Directory) valid() bool {
	if d.Profiles == nil || d.Sessions == nil {
		return false
	}
	ids := make(map[string]bool)
	for _, p := range d.Profiles {
		if !p.valid() || ids[p.ID] {
			return false
		}
		ids[p.ID] = true
	}

	clear(ids)
	for _, s := range d.Sessions {
		if !s.valid() || ids[s.ID] {
			return false
		}
		ids[s.ID] = true
	}
	return true
}
