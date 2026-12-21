package showcase

import "strings"

func optional(text string) *string {
	if text == "" {
		return nil
	}
	return &text
}

func (f Form) source() *Source {
	note := strings.TrimSpace(f.Note)
	if note == "" && f.TaskID == "" {
		return nil
	}
	return &Source{TaskID: optional(f.TaskID), Note: note}
}

func sameSource(a, b *Source) bool {
	if a == nil || b == nil {
		return a == b
	}
	return a.Note == b.Note && (a.TaskID == b.TaskID ||
		a.TaskID != nil && b.TaskID != nil && *a.TaskID == *b.TaskID)
}

// Сверяем редакцию до запуска цепочки. При конфликте интерфейс получает
// уже прочитанную свежую карточку, но введённые человеком поля не стирает.
func (c *call) current(q Query) bool {
	if !c.project("GET", q.ID, "", nil) {
		return false
	}
	if c.page.Project.Revision != q.Revision {
		c.page.Error = "filmConflict"
		return false
	}
	return true
}

// Внутри цепочки каждая правка адресуется принятой редакции предыдущего
// ответа. После отказа не повторяем запись и не запускаем следующий этап.
func (c *call) update(suffix string, body map[string]any) bool {
	p := c.page.Project
	body["expectedRevision"] = p.Revision
	return c.project("PUT", p.ID, suffix, body)
}

// При конфликтах и частичной записи сохраняем исходный отказ отдельно.
// Если сервер успел записать бриф, следующая попытка получит его новую редакцию.
func (c *call) reconcile(id string) {
	failure, message := c.page.Error, c.page.Message
	if c.ctx.Err() == nil && failure != "access" {
		c.project("GET", id, "", nil)
	}
	c.page.Error, c.page.Message = failure, message
}

// Создание допускает пустую цель. Для разбора требуется выбор реального стенда,
// в том числе когда номер задачи сам по себе совпадает с номером песочницы.
func (c *call) configure(q Query) {
	form := *q.Form
	form.Title = strings.TrimSpace(form.Title)
	if q.ID == "" {
		body := map[string]any{"title": form.Title}
		if form.Target != nil {
			body["kind"], body["id"] = form.Target.Kind, form.Target.ID
		}
		if !c.project("POST", "", "", body) {
			return
		}
	} else if !c.current(q) {
		return
	}
	p := c.page.Project
	if q.Kind == "prepare" && len(p.Scenes) > 0 && !q.Replace {
		c.page.Error = "filmConfirmReplace"
		return
	}
	if !c.apply(form, q.ID != "") {
		c.reconcile(p.ID)
		return
	}
	if q.Kind == "save" {
		return
	}

	project := c.page.Project
	if project.Target == nil || project.Target.Status != "ready" ||
		project.Ref == nil || *project.Ref != *form.Target {
		c.page.Error = "filmTargetMissing"
		return
	}
	if !c.project("POST", p.ID, "/analyze", struct{}{}) {
		c.reconcile(p.ID)
	}
}

// Сервер хранит привязку к поколению стенда. Даже совпадающий номер не
// означает согласие переподключиться, для этого в форме есть отдельное действие.
func (c *call) apply(f Form, existing bool) bool {
	p := c.page.Project
	if existing && f.Target != nil && (p.Ref == nil || *p.Ref != *f.Target || f.Reconnect) {
		if !c.update("/target", map[string]any{"ref": f.Target}) {
			return false
		}
	}
	if f.Title != p.Title && !c.update("", map[string]any{"title": f.Title}) {
		return false
	}
	// Отсутствие источника и явно пустой выбор различаются в серверном
	// контракте. Одна смена голоса не должна состарить готовый сценарий.
	source := f.source()
	if source == nil && p.Source != nil && p.Source.TaskID == nil && p.Source.Note == "" {
		source = p.Source
	}
	if !sameSource(p.Source, source) {
		if !c.update("/source", map[string]any{"source": source}) {
			return false
		}
	}
	if p.Voice != f.VoiceRef || p.Pace != f.Pace {
		return c.update("/voice", map[string]any{"voiceRef": optional(f.VoiceRef), "pace": optional(f.Pace)})
	}
	return true
}

// Не отправляем снимок сцены целиком. Сервер сам сохраняет команды,
// загруженную дорожку и привязки, не затронутые правкой человека.
func (c *call) edit(q Query) {
	e := q.Edit
	data := map[string]any{
		"expectedRevision": q.Revision, "title": e.Title, "narration": e.Narration,
		"caption": e.Caption, "subtitleText": e.Subtitle,
	}
	if !c.project("PUT", q.ID, "/scenes/"+e.ID, data) && c.page.Error == "filmConflict" {
		c.reconcile(q.ID)
	}
}
