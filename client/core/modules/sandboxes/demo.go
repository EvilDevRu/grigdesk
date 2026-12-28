package sandboxes

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strconv"
	"sync"
	"time"
)

type memory struct {
	sync.Mutex
	data *overview
}

var example memory

// RemoveSampleStand синхронизирует пример после подтверждённого сноса
// из конвейера. Ручной стенд с тем же номером принадлежит другой операции.
func RemoveSampleStand(task, profile string) {
	example.Lock()
	defer example.Unlock()

	if example.data == nil {
		example.data = initial(demo, time.Now())
	}
	if example.data != nil {
		example.data.Entries = slices.DeleteFunc(example.data.Entries, func(e entry) bool {
			return e.Owner == "pipeline" && e.Task == task && e.Profile == profile
		})
	}
}

var demoJobAges = [...]time.Duration{
	134 * time.Minute,
	8 * 24 * time.Hour,
	185 * time.Minute,
	22 * time.Minute,
	12 * time.Minute,
}

// Даты привязаны к первому открытию примера и сохраняются при обновлении.
// Дополнительные задания получают последний заданный возраст.
func initial(raw []byte, now time.Time) *overview {
	var data overview
	if json.Unmarshal(raw, &data) != nil {
		return nil
	}
	for i := range data.Jobs {
		age := demoJobAges[min(i, len(demoJobAges)-1)]
		start := now.Add(-age)
		data.Jobs[i].StartedAt = start.Format(time.RFC3339)
		data.Jobs[i].FinishedAt = start.Add(108 * time.Second).Format(time.RFC3339)
		if i < len(data.Entries) {
			data.Entries[i].UpdatedAt = data.Jobs[i].StartedAt
		}
	}
	return &data
}

// Снимок отделён от изменяемого примера, в том числе при параллельном чтении
// журнала и списка. Скрипты, реальные пути и сеть здесь не используются.
func (m *memory) respond(ctx context.Context, q Query, now time.Time) Reply {
	m.Lock()
	defer m.Unlock()
	if m.data == nil {
		m.data = initial(demo, now)
	}
	if m.data == nil || ctx.Err() != nil {
		return Reply{Error: "invalid"}
	}
	m.advance(now)
	raw, _ := json.Marshal(m.data)
	var data overview
	if json.Unmarshal(raw, &data) != nil || !data.prepare() {
		return Reply{Error: "invalid"}
	}

	switch q.Kind {
	case "overview":
		return Reply{Overview: &data}
	case "log":
		return data.log(q)
	}
	if failure := data.allow(q); failure != "" {
		return Reply{Error: failure}
	}
	if q.Task == "" {
		q.Task = m.data.freeNumber()
		if q.Task == "" {
			return Reply{Error: "sandboxNoNumbers"}
		}
	}
	j := job{
		Stand: Stand{
			Task:    q.Task,
			Profile: q.Profile,
		},
		Action:    q.Kind,
		ActionID:  q.Action,
		State:     "running",
		Index:     1,
		Total:     4,
		StartedAt: now.Format(time.RFC3339Nano),
	}
	for _, e := range data.Entries {
		if e.Task != j.Task {
			continue
		}
		for _, action := range e.Actions {
			if action.ID == q.Action {
				j.ActionLabel = action.Label
			}
		}
	}
	m.data.Jobs = slices.DeleteFunc(m.data.Jobs, func(previous job) bool {
		return previous.Task == q.Task
	})
	m.data.Jobs = append(m.data.Jobs, j)
	return Reply{Job: &j}
}

// Выделяем отдельный номер и для ещё не попавшего в реестр подъёма.
// Завершённый снос возвращает номер в доступный диапазон.
func (o *overview) freeNumber() string {
	used := map[string]bool{}
	for _, e := range o.Entries {
		used[e.Task] = true
	}
	for _, j := range o.Jobs {
		if j.State == "running" {
			used[j.Task] = true
		}
	}
	for i := o.Range.From; i <= o.Range.To; i++ {
		if id := strconv.Itoa(i); !used[id] {
			return id
		}
	}
	return ""
}

// Временную шкалу читает тот же опрос, что обновляет настоящий реестр.
// Подъём сначала появляется заданием, после финального шага — ручным стендом.
func (m *memory) advance(now time.Time) {
	for i := range m.data.Jobs {
		j := &m.data.Jobs[i]
		if j.State != "running" {
			continue
		}
		started, _ := time.Parse(time.RFC3339Nano, j.StartedAt)
		step := int(now.Sub(started) / (2 * time.Second))
		j.Index = min(j.Total, step+1)
		if step < j.Total {
			continue
		}
		j.State = "done"
		j.FinishedAt = started.Add(time.Duration(j.Total) * 2 * time.Second).Format(time.RFC3339Nano)
		switch j.Action {
		case "up":
			m.data.add(*j)
		case "down":
			m.data.Entries = slices.DeleteFunc(m.data.Entries, func(e entry) bool {
				return e.Task == j.Task
			})
		}
	}
}

// Для нового демонстрационного стенда пути не выдумываем. Работу с редактором
// показывают исходные записи с копиями из общего автономного каталога.
func (o *overview) add(j job) {
	used := map[int]bool{}
	for _, e := range o.Entries {
		if e.Slot != nil {
			used[*e.Slot] = true
		}
	}
	slot := 1
	for used[slot] {
		slot++
	}
	fe := 4300 + slot
	api := 8300 + slot
	ok := true
	o.Entries = append(o.Entries, entry{
		Stand:      j.Stand,
		Owner:      "manual",
		Slot:       &slot,
		FePort:     &fe,
		APIPort:    &api,
		StandAlive: &ok,
		FeAlive:    &ok,
		Binding:    "verified",
		Removable:  &ok,
		Repos:      []folder{},
		UpdatedAt:  j.FinishedAt,
	})
}

// В демонстрации журнал — только вывод условного процесса. Введённые параметры
// формы не дублируются в нём и не попадают в файлы на диске.
func (o *overview) log(q Query) Reply {
	for _, j := range o.Jobs {
		if j.Task != q.Task || j.Action != q.Action {
			continue
		}
		text := fmt.Sprintf("[demo] %s  #%s  %s\n", j.StartedAt, j.Task, j.Profile)
		text += fmt.Sprintf("[%d/%d] %s %s  ·  %s\n", j.Index, j.Total, j.Action, j.ActionID, j.State)
		text += j.Label + "\n" + j.Message
		truncated := false
		return Reply{Log: &output{
			Task:      j.Task,
			Action:    j.Action,
			State:     j.State,
			Text:      &text,
			Truncated: &truncated,
		}}
	}
	return Reply{Error: "sandboxLogMissing"}
}
