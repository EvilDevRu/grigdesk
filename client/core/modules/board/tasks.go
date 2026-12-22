package board

import (
	"cmp"
	"context"
	"encoding/json"
	"slices"
	"strings"

	"grigdesk.local/tools/client/core/platform/transport"
)

// Task содержит только поля, которые нужны окну. Номер остаётся строкой до
// HTTP-запроса, чтобы JavaScript не округлил длинный идентификатор трекера.
type Task struct {
	ID          string   `json:"id"`
	Key         string   `json:"key,omitempty"`
	Title       string   `json:"title"`
	Description string   `json:"description,omitempty"`
	Status      string   `json:"status"`
	Kind        string   `json:"kind"`
	Created     string   `json:"created"`
	Deadline    string   `json:"deadline"`
	Overdue     bool     `json:"overdue"`
	Project     string   `json:"project"`
	GroupID     string   `json:"groupId"`
	Responsible string   `json:"responsible"`
	Creator     string   `json:"creator"`
	Roles       []string `json:"roles,omitempty"`
	TimerKnown  bool     `json:"timerKnown"`
	Running     bool     `json:"running"`
	Started     int64    `json:"started"`
	Elapsed     int64    `json:"elapsed"`
	Checks      []Check  `json:"checks,omitempty"`
}

type snapshot struct {
	identity
	TrackerID                                     string
	Tasks, ToReview, Created, Accomplice, Auditor []rawTask
}

type rawTask struct {
	ID                                            json.Number
	Key, Title, Description, Source               string
	StatusText, StatusLabel, StatusKind           string
	LegacyLabel                                   string `json:"status_label"`
	CreatedAt, Deadline                           string
	Overdue                                       bool
	Group, GroupID, Creator, CreatorID, CreatedBy json.RawMessage
	GroupName                                     string          `json:"group_name"`
	LegacyGroup                                   json.RawMessage `json:"group_id"`
	Responsible, ResponsibleID                    json.RawMessage
	TimerKnown                                    *bool
	TimerRunning                                  bool
	TimerStartedAt, TimerElapsed                  json.Number
	Checklist                                     json.RawMessage
}

// В списке проект и исполнитель приходят подписями. В деталях то же
// поле может содержать объект с именем, номером и служебными полями.
func named(raw json.RawMessage) (string, string) {
	if len(raw) != 0 && raw[0] == '{' {
		var item struct {
			ID   json.RawMessage
			Name string
		}
		if json.Unmarshal(raw, &item) == nil {
			return scalar(item.ID), strings.TrimSpace(item.Name)
		}
		return "", ""
	}
	return "", scalar(raw)
}

// Номер в ответе бывает строкой или числом. Пропускаем только скалярные
// значения и не декодируем номера задач через числа с плавающей точкой.
func scalar(raw json.RawMessage) string {
	if len(raw) == 0 || string(raw) == "null" {
		return ""
	}
	if raw[0] == '"' {
		var s string
		if json.Unmarshal(raw, &s) == nil {
			return strings.TrimSpace(s)
		}
	}
	if raw[0] >= '0' && raw[0] <= '9' {
		return string(raw)
	}
	return ""
}

// Не считаем поручением задачу себе или задачу без исполнителя.
// Старые строки, где драйвер вообще не передал исполнителя, сохраняем.
func (r rawTask) delegated() bool {
	if r.ResponsibleID == nil {
		_, name := named(r.Responsible)
		return r.Responsible == nil || name != ""
	}
	person := scalar(r.ResponsibleID)
	author, _ := named(r.Creator)
	by, _ := named(r.CreatedBy)
	creator := cmp.Or(scalar(r.CreatorID), author, by, scalar(r.CreatedBy))
	return person != "" && person != "0" && person != creator
}

// Не толкуем числовые статусы конкретного поставщика. Карточка сохраняет
// его подпись, а группировка использует только общее поле statusKind.
func (r rawTask) task(details bool) Task {
	id, group := named(r.Group)
	_, person := named(r.Responsible)
	_, author := named(r.Creator)
	started, _ := r.TimerStartedAt.Float64()
	elapsed, _ := r.TimerElapsed.Float64()
	row := Task{
		ID: r.ID.String(), Key: strings.TrimSpace(r.Key), Title: strings.TrimSpace(r.Title),
		Status: cmp.Or(strings.TrimSpace(r.StatusText), strings.TrimSpace(r.StatusLabel), r.LegacyLabel),
		Kind:   r.StatusKind, Created: r.CreatedAt, Deadline: r.Deadline, Overdue: r.Overdue,
		Project: cmp.Or(group, r.GroupName), GroupID: cmp.Or(scalar(r.GroupID), id, scalar(r.LegacyGroup)),
		Responsible: person, Creator: author,
		TimerKnown: r.TimerKnown == nil || *r.TimerKnown, Running: r.TimerRunning,
		Started: max(int64(started), 0), Elapsed: max(int64(elapsed), 0),
	}
	if details {
		row.Description = plain(r.Description)
		row.Checks = checklist(r.Checklist)
	}
	return row
}

// Объединяем только роли одного подтверждённого источника. Номер задачи
// вполне может повторяться в соседнем ответе. Порядок ролей и строк стабилен.
func (s snapshot) rows() ([]Task, string) {
	if s.Tasks == nil {
		return nil, "invalid"
	}
	result := make([]Task, 0, len(s.Tasks))
	indices := make(map[string]int)
	for _, group := range []struct {
		role  string
		tasks []rawTask
	}{
		{"mine", s.Tasks}, {"review", s.ToReview}, {"assigned", s.Created},
		{"participant", s.Accomplice}, {"observer", s.Auditor},
	} {
		inRole := make(map[string]bool)
		for _, raw := range group.tasks {
			id := raw.ID.String()
			if !numberPattern.MatchString(id) || strings.TrimSpace(raw.Title) == "" ||
				raw.Source != "" && raw.Source != s.Source {
				return nil, "invalid"
			}
			if inRole[id] {
				continue
			}
			inRole[id] = true
			i, exists := indices[id]
			if group.role == "assigned" && (exists && slices.Contains(result[i].Roles, "mine") || !raw.delegated()) {
				// Задача без исполнителя может идти по таймеру или иметь
				// неизвестное состояние учёта. Оба случая влияют на шапку.
				unknown := raw.TimerKnown != nil && !*raw.TimerKnown
				if !exists && s.Capabilities.Timer && (raw.TimerRunning || unknown) {
					indices[id] = len(result)
					result = append(result, raw.task(false))
				}
				continue
			}
			if !exists {
				i = len(result)
				indices[id] = i
				result = append(result, raw.task(false))
			}
			result[i].Roles = append(result[i].Roles, group.role)
		}
	}
	return result, ""
}

// Загружаем адресный снимок отдельно от личных меток. Фоновая проверка
// таймеров не должна инициализировать историю просмотренных задач.
func readSnapshot(ctx context.Context, port int, q Query) (snapshot, string) {
	var data snapshot
	opts := transport.Options{Generation: q.Generation, Background: q.Background}
	if failure := readJSON(ctx, port, q.prefix()+"/dashboard", opts, &data); failure != "" {
		return snapshot{}, failure
	}
	if data.TrackerID != q.Driver || data.Generation == nil || *data.Generation != *q.Generation {
		return snapshot{}, "expired"
	}
	if data.Source != "" && !validSource(q.Driver, data.Source) {
		return snapshot{}, "invalid"
	}
	return data, ""
}

// Если учётную запись подтвердить не удалось, показываем полученные
// строки без личных меток и без команд.
func dashboard(ctx context.Context, port int, q Query) Page {
	data, failure := readSnapshot(ctx, port, q)
	if failure != "" {
		return Page{Error: failure}
	}
	rows, failure := data.rows()
	if failure != "" {
		return Page{Error: failure}
	}
	page := Page{Rows: rows, Source: data.Source}
	if data.Source != "" {
		q.Source = data.Source
		page.Capabilities = &data.Capabilities
		page.Personal = readPersonal(ctx, port, q, rows)
	}
	return page
}
