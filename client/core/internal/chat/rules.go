package chat

import (
	"regexp"
	"strings"

	"grigdesk.local/tools/client/core/internal/directory"
)

var idPattern = regexp.MustCompile("^[a-zA-Z0-9_-]{1,64}$")

// ValidID проверяет идентификаторы разговоров и ходов до обращения к хранилищу.
// Одинаковые ограничения действуют для списка, истории и команд.
func ValidID(id string) bool {
	return idPattern.MatchString(id)
}

type Draft struct {
	Text  string
	Files []string
}

// Valid допускает сообщение без текста при наличии вложения.
// Ограничение текста измеряется в байтах до загрузки файлов.
func (d Draft) Valid() bool {
	return len(d.Files) <= 8 && len(d.Text) <= 256<<10 &&
		(len(d.Files) > 0 || strings.TrimSpace(d.Text) != "")
}

// Message фиксирует текст и время одной отправки. Локальные пути остаются
// в черновике, адаптер добавляет только уже подготовленные вложения.
func (d Draft) Message(now int64, turnID string) Message {
	return Message{Role: "user", Text: d.Text, SentAt: now, TurnID: turnID}
}

// CanEdit защищает содержимое разговора от перезаписи устаревшей версией.
// Операции над самой карточкой, например восстановление из архива, независимы.
func (h Head) CanEdit(revision int64) bool {
	return !h.Archived && h.Revision == revision
}

// CheckTarget проверяет адресата до загрузки файлов или работы с памятью.
// Задача может отсутствовать, но её номер не должен менять маршрут запроса.
func (h Head) CheckTarget() string {
	if !h.ModelRef.Complete() {
		return "noModel"
	}
	if h.TaskID != nil {
		if _, ok := directory.TaskString(h.TaskID); !ok {
			return "invalid"
		}
	}
	return ""
}

type Preview struct {
	WorkspaceKey string
	Revision     int64
	Transfer     string
}

// Check разрешает продолжение только без потери памяти исполнителя.
// Предварительный просмотр и последующая запись относятся к одной ревизии.
func (p Preview) Check(revision int64) string {
	if p.WorkspaceKey == "" || (p.Transfer != "resume" && p.Transfer != "none") {
		return "transfer"
	}
	if p.Revision != revision {
		return "expired"
	}
	return ""
}

type Receipt struct {
	OK      bool
	Stale   bool
	Dropped int
}

// Check требует подтверждения всей записи. Частичное сохранение опасно
// и для смены параметров, и для запуска модели после добавления реплики.
func (r Receipt) Check() string {
	if !r.OK || r.Stale || r.Dropped != 0 {
		return "expired"
	}
	return ""
}
