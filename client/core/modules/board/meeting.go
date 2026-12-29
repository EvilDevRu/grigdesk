package board

import (
	"context"
	"encoding/json"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"grigdesk.local/tools/client/core/internal/meeting"
	"grigdesk.local/tools/client/core/platform/transport"
)

// Meeting задаёт только поля формы задачи из встречи. Ссылок и путей
// к исходникам здесь нет, у вложений разрешены имена из каталога media.
type Meeting struct {
	Responsible string
	Creator     string
	Priority    int
	Frame       string
	Clip        string
}

func optionalID(value string) bool {
	return value == "" || numberPattern.MatchString(value)
}

// Некоторые драйверы адресуют исполнителя строковым accountId. Сохраняем
// его целиком, не превращая ошибочный числовой номер в строковую учётку.
func userID(value string) bool {
	if numberPattern.MatchString(value) {
		return true
	}
	if value == "" || strings.TrimSpace(value) != value || utf8.RuneCountInString(value) > 100 ||
		strings.IndexFunc(value, unicode.IsControl) >= 0 {
		return false
	}
	_, err := strconv.ParseFloat(value, 64)
	return err != nil
}

// Обычная форма доски не передаёт поля встречи. Сохраняем её прежнее
// поведение, включая умолчания конкретного поставщика.
func (m *Meeting) valid() bool {
	return m == nil || optionalID(m.Creator) && (m.Responsible == "" || userID(m.Responsible)) &&
		m.Priority >= 0 && m.Priority <= 2 && (m.Frame == "" || meeting.Frame(m.Frame)) &&
		(m.Clip == "" || meeting.Clip(m.Clip))
}

// Проверку возможностей повторяем после подтверждения источника. Пока
// открыт черновик, у поставщика могли измениться доступные команды.
func (q Query) canAssign(c Capabilities) bool {
	if q.Kind != "create" {
		return true
	}
	if q.Group != "" && !c.Projects {
		return false
	}
	m := q.Meeting
	return m == nil || (c.Users || m.Creator == "" && m.Responsible == "") &&
		(c.Attachments || m.Frame == "" && m.Clip == "")
}

// Пустой выбор оставляем на усмотрение трекера. Ноль не является
// пользователем, а снятое вложение должно полностью исчезать из запроса.
func (m *Meeting) fill(payload map[string]any) {
	payload["priority"] = m.Priority
	if m.Creator != "" {
		payload["createdById"] = m.Creator
	}
	if m.Responsible != "" {
		payload["responsibleId"] = m.Responsible
	}
	if m.Frame != "" {
		payload["frames"] = []string{m.Frame}
	}
	if m.Clip != "" {
		payload["clips"] = []string{m.Clip}
	}
}

// Загружаем справочники по возможностям выбранного драйвера без чтения
// доски. Недоступный список не мешает редактировать текст черновика.
func createOptions(ctx context.Context, port int, q Query) Page {
	current, failure := loadIdentity(ctx, port, q)
	if failure != "" {
		return Page{Error: failure}
	}
	caps := current.Capabilities
	if !caps.Create {
		return Page{Error: "boardUnsupported"}
	}
	page := Page{
		Source:       current.Source,
		Capabilities: &caps,
	}
	if caps.Projects {
		page.Groups, failure = choices(ctx, port, q, "groups")
		if failure != "" {
			page.Unavailable = append(page.Unavailable, "groups")
		}
	}
	if caps.Users && !q.GroupsOnly {
		page.Users, failure = choices(ctx, port, q, "users")
		if failure != "" {
			page.Unavailable = append(page.Unavailable, "users")
		}
	}
	return page
}

// Декодируем целые числа напрямую, минуя float64. Строковый идентификатор
// допустим только в справочнике пользователей, у проектов остаются номера.
func choiceID(raw json.RawMessage, kind string) string {
	if numberPattern.Match(raw) {
		return string(raw)
	}
	var value string
	if json.Unmarshal(raw, &value) != nil {
		return ""
	}
	if numberPattern.MatchString(value) || kind == "users" && userID(value) {
		return value
	}
	return ""
}

// Оба справочника используют один формат строк. Возвращаем только ключи
// и подписи, без профилей, ссылок на фотографии и служебных полей.
func choices(ctx context.Context, port int, q Query, kind string) ([]Group, string) {
	type item struct {
		ID   json.RawMessage
		Name string
	}
	var data struct {
		Users  []item
		Groups []item
	}
	opts := transport.Options{Generation: q.Generation}
	if failure := readJSON(ctx, port, q.prefix()+"/"+kind, opts, &data); failure != "" {
		return nil, failure
	}
	rows := data.Groups
	if kind == "users" {
		rows = data.Users
	}
	if rows == nil {
		return nil, "invalid"
	}
	result := make([]Group, 0, len(rows))
	for _, row := range rows {
		id := choiceID(row.ID, kind)
		name := strings.TrimSpace(row.Name)
		if id != "" && name != "" {
			result = append(result, Group{
				ID:   id,
				Name: name,
			})
		}
	}
	return result, ""
}
