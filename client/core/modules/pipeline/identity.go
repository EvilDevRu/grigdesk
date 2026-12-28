package pipeline

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"reflect"
	"strings"
)

type mobile struct {
	Profile  string  `json:"profile"`
	Attempt  string  `json:"attempt"`
	Node     *string `json:"node"`
	State    string  `json:"state"`
	Stop     *string `json:"stop"`
	Sequence int64   `json:"sequence"`
	Head     string  `json:"headEventHash"`
	PID      int64   `json:"orchPid"`
	Terminal *string `json:"terminal"`
}

type visit struct {
	ID       string  `json:"visitId"`
	Hash     string  `json:"stopHash"`
	State    string  `json:"state"`
	Decision *string `json:"decisionHash"`
}

type prelude struct {
	Profile   string `json:"profile"`
	Attempt   string `json:"attempt"`
	PID       int64  `json:"orchPid"`
	Bootstrap *visit `json:"bootstrap"`
}

type closedPrelude struct {
	Profile  string `json:"profile"`
	Attempt  string `json:"attempt"`
	Terminal string `json:"terminal"`
}

type head struct {
	Mobile   *mobile
	Prelude  *prelude
	Closed   *closedPrelude
	Running  bool
	Terminal string
}

type stateReply struct {
	Identity json.RawMessage
	Running  *bool
	Profile  string
	Attempt  string
	Terminal string
}

// Хеш связывает открытый экран с неизменённой головой журнала именно
// этой задачи. Параметры запуска и сам PID в QML не передаются.
func (h head) revision(task string) string {
	body, _ := json.Marshal(h)
	return digest(task + ":" + string(body))
}

func digest(value string) string {
	sum := sha256.Sum256([]byte(value))
	return hex.EncodeToString(sum[:])
}

// Основание на сервере хешируется как JSON.stringify(text). Экранирование
// HTML и разделителей строк в Go отличается, буквальные обратные слеши сохраняем.
func basisHash(text string) string {
	raw, _ := json.Marshal(text)
	plain := strings.NewReplacer(
		`\\`, `\\`,
		`\u003c`, "<",
		`\u003e`, ">",
		`\u0026`, "&",
		`\u2028`, "\u2028",
		`\u2029`, "\u2029",
	)
	return digest(plain.Replace(string(raw)))
}

// Сравнение после обратного кодирования сохраняет различие между null,
// пропущенным полем и нулём. Неизвестная версия не получает права на запись.
func exact(raw json.RawMessage, target any) bool {
	if json.Unmarshal(raw, target) != nil {
		return false
	}

	encoded, err := json.Marshal(target)
	var before, after any
	return err == nil && json.Unmarshal(raw, &before) == nil &&
		json.Unmarshal(encoded, &after) == nil && reflect.DeepEqual(before, after)
}

func optional(value *string) bool {
	return value == nil || symbolPattern.MatchString(*value)
}

func positiveOrZero(value int64) bool {
	return value >= 0 && value <= 1<<53-1
}

func (m mobile) valid() bool {
	return optional(m.Node) && optional(m.Stop) && optional(m.Terminal) &&
		symbolPattern.MatchString(m.State) && digestPattern.MatchString(m.Head) &&
		positiveOrZero(m.PID) && positiveOrZero(m.Sequence)
}

// До первого вопроса у разведки нет визита. Если он уже появился,
// ответ должен адресовать конкретную запись и известное состояние.
func (p prelude) valid() bool {
	b := p.Bootstrap
	return positiveOrZero(p.PID) && (b == nil || visitPattern.MatchString(b.ID) &&
		digestPattern.MatchString(b.Hash) && (b.Decision == nil || digestPattern.MatchString(*b.Decision)) &&
		(b.State == "waiting" || b.State == "answered" || b.State == "running"))
}

// Состояния этапа и разведки взаимоисключающие. Явный null в первом
// ответе разрешает читать подготовку, ошибка чтения не меняет фазу.
func (c connection) current() (head, string) {
	var state stateReply
	if failure := c.get(c.path()+"/mobile-state", &state); failure != "" {
		return head{}, failure
	}
	if state.Running == nil || state.Identity == nil {
		return head{}, "invalid"
	}
	if bytes.Equal(state.Identity, []byte("null")) {
		return c.preparation()
	}

	var snapshot mobile
	if !exact(state.Identity, &snapshot) || !snapshot.valid() {
		return head{}, "invalid"
	}
	if snapshot.Profile != c.Profile || snapshot.Attempt != c.Attempt {
		return head{}, "expired"
	}
	result := head{
		Mobile:  &snapshot,
		Running: *state.Running,
	}
	if snapshot.Terminal != nil {
		result.Terminal = *snapshot.Terminal
	}
	return result, ""
}

// После закрытия до первого этапа визита уже нет. Сохраняем адрес и итог
// для архивации именно этой попытки, без права продолжить её выполнение.
func (c connection) preparation() (head, string) {
	var state stateReply
	if failure := c.get(c.path()+"/prelude-state", &state); failure != "" {
		return head{}, failure
	}
	if state.Profile != c.Profile || state.Attempt != c.Attempt || state.Running == nil {
		return head{}, "expired"
	}
	if state.Terminal != "" && bytes.Equal(state.Identity, []byte("null")) {
		return head{
			Closed: &closedPrelude{
				Profile:  state.Profile,
				Attempt:  state.Attempt,
				Terminal: state.Terminal,
			},
			Terminal: state.Terminal,
			Running:  *state.Running,
		}, ""
	}

	var snapshot prelude
	if !exact(state.Identity, &snapshot) || !snapshot.valid() || state.Terminal != "" ||
		snapshot.Profile != c.Profile || snapshot.Attempt != c.Attempt {
		return head{}, "expired"
	}
	return head{
		Prelude: &snapshot,
		Running: *state.Running,
	}, ""
}

// Подтверждение никогда не переносится на новый заход, даже если
// имя этапа, номер задачи и профиль не поменялись.
func (c connection) verify() (head, string) {
	if !c.addressable() || !digestPattern.MatchString(c.Revision) {
		return head{}, "invalid"
	}
	snapshot, failure := c.current()
	if failure != "" {
		return head{}, failure
	}
	if c.Revision != snapshot.revision(c.Task) {
		return head{}, "expired"
	}
	return snapshot, ""
}
