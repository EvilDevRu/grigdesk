package showcase

import (
	"cmp"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"slices"
	"strings"
	"time"

	"grigdesk.local/tools/client/core/internal/audio"
	"grigdesk.local/tools/client/core/platform/transport"
)

// Разбор на сервере включает бриф, работу модели и проверку на стенде.
// Запуск сборки отвечает сразу, долгое ожидание идёт отдельными короткими чтениями.
func Timeout(q Query) time.Duration {
	if q.Kind == "attach" {
		return 5 * time.Minute
	}
	if q.Kind == "prepare" {
		return 30 * time.Minute
	}
	if q.Kind == "save" || q.Kind == "voices" || q.Kind == "list" {
		return 90 * time.Second
	}
	return 40 * time.Second
}

type call struct {
	ctx  context.Context
	port int
	page Page
}

// Отправляем только сформированное модулем тело. Для пустых POST требуется
// объект: тогда транспорт ставит Origin, а Fastify получает корректный JSON.
func (c *call) exchange(method, path string, input, result any) bool {
	var data []byte
	var problem transport.Problem
	opts := transport.Options{Problem: &problem}
	if input != nil {
		var err error
		data, err = json.Marshal(input)
		if err != nil {
			c.page.Error = "invalid"
			return false
		}
		opts.MIME = "application/json"
	}

	raw, reason := transport.Exchange(c.ctx, c.port, method, base+path, data, opts)
	if reason != "" {
		c.page.Error = reason
		if reason == "rejected" || reason == "expired" {
			c.page.Error = "filmRejected"
		}
		switch problem.Error {
		case "revision_conflict", "build_request_conflict":
			c.page.Error = "filmConflict"
		case "take_missing":
			c.page.Error = "soundMissing"
		case "plugin_disabled":
			c.page.Error = "filmDisabled"
		case "target_unavailable", "target_changed":
			c.page.Error = "filmTargetMissing"
		case "script_busy", "target_busy":
			c.page.Error = "filmBusy"
		}
		if reason != "access" && problem.Error != "" {
			c.page.Message = strings.TrimSpace(problem.Message)
		}
		return false
	}
	if json.Unmarshal(raw, result) != nil {
		c.page.Error = "invalid"
		return false
	}
	return true
}

// В карточке не допускаем смешение разных роликов и дублей сцен.
// Старый вид ссылки task оставляем читаемым, подключить его заново нельзя.
func (p Project) valid() bool {
	if p.Version != 2 || !objectID.MatchString(p.ID) || p.Revision < 1 ||
		p.Revision > 1<<53-1 || p.Scenes == nil || p.Title == "" {
		return false
	}
	if p.Ref != nil && !p.Ref.valid() && !(p.Ref.Kind == "task" && sandboxID.MatchString(p.Ref.ID)) {
		return false
	}
	if p.Target != nil && p.Target.Status != "ready" && p.Target.Status != "blocked" {
		return false
	}
	if p.Final != nil && (!p.Final.Video.valid("final") ||
		p.Final.Subtitles != nil && !p.Final.Subtitles.valid("subtitles")) {
		return false
	}

	seen := map[string]bool{}
	for _, s := range p.Scenes {
		if !sceneID.MatchString(s.ID) || seen[s.ID] || s.Actions == nil ||
			s.Frame != nil && !s.Frame.valid("frame") || s.Audio != nil && !s.Audio.valid("audio") {
			return false
		}
		if take := s.AudioSource.Take; take != nil && (s.AudioSource.Kind != "recorded" ||
			s.Audio == nil || !audio.ValidPeaks(take.Peaks)) {
			return false
		}
		seen[s.ID] = true
	}
	return true
}

// После каждого успешного шага сохраняем полную принятую редакцию.
// Если последующий шаг не пройдёт, окно продолжит с уже созданным роликом.
func (c *call) project(method, id, suffix string, body any) bool {
	var project Project
	path := suffix
	if id != "" {
		path = "/" + id + suffix
	}
	if !c.exchange(method, path, body, &project) {
		return false
	}
	if !project.valid() || id != "" && project.ID != id {
		c.page.Error = "invalid"
		return false
	}

	slices.SortStableFunc(project.Scenes, func(a, b Scene) int {
		return cmp.Compare(a.Order, b.Order)
	})
	c.page.Project = &project
	return true
}

// Подпись стенда не подменяет его тип и номер. Сохраняем также недоступные
// варианты, чтобы человек мог увидеть причину отказа до создания ролика.
func (c *call) overview() {
	var list Overview
	if !c.exchange("GET", "", nil, &list) {
		return
	}
	if list.Projects == nil || list.Targets == nil {
		c.page.Error = "invalid"
		return
	}
	for _, option := range list.Targets {
		if !option.Ref.valid() || (option.Status != "ready" && option.Status != "blocked") {
			c.page.Error = "invalid"
			return
		}
	}
	for _, project := range list.Projects {
		if !objectID.MatchString(project.ID) || project.SceneCount < 0 {
			c.page.Error = "invalid"
			return
		}
	}
	for _, run := range list.Runs {
		if !run.valid() {
			c.page.Error = "invalid"
			return
		}
	}
	slices.SortStableFunc(list.Projects, func(a, b Summary) int {
		return strings.Compare(b.UpdatedAt, a.UpdatedAt)
	})
	c.page.Overview = &list
}

// Возможность смены темпа у отдельного диктора имеет приоритет перед общей
// настройкой движка. Не запускаем установку и не выбираем облако за человека.
func (c *call) voices() {
	var catalog struct {
		Engines []struct {
			ID, Name, Kind string
			Pace           *bool
			Voices         []struct {
				ID, Name, Language string
				Available          bool
				Capabilities       *struct{ Pace bool }
			}
		}
	}
	if !c.exchange("GET", "/voices", nil, &catalog) {
		return
	}
	if catalog.Engines == nil {
		c.page.Error = "invalid"
		return
	}

	for _, engine := range catalog.Engines {
		for _, v := range engine.Voices {
			ref := engine.ID + ":" + v.ID
			if !v.Available || !voiceID.MatchString(ref) {
				continue
			}
			pace := engine.Pace == nil || *engine.Pace
			if v.Capabilities != nil {
				pace = v.Capabilities.Pace
			}
			c.page.Voices = append(c.page.Voices, Voice{
				ID: ref, Name: cmp.Or(v.Name, v.ID), Language: v.Language,
				Engine: engine.Name, Cloud: engine.Kind == "cloud", Pace: pace,
			})
		}
	}
}

// BuildRun живёт на сервере. Новый идентификатор создаётся один раз на
// явное нажатие, а опрос и отмена обращаются только к принятому запуску.
func (c *call) run(q Query) {
	method, path := "GET", "/builds/"+q.RunID
	var body any
	switch q.Kind {
	case "build":
		if !c.current(q) {
			return
		}
		p := c.page.Project
		if len(p.Scenes) == 0 || !sameSource(p.Source, p.ScriptSource) {
			c.page.Error = "filmNeedScript"
			return
		}
		var token [16]byte
		rand.Read(token[:])
		body = map[string]any{"revision": q.Revision, "requestId": hex.EncodeToString(token[:])}
		method, path = "POST", "/"+q.ID+"/build"
	case "cancel":
		c.exchangeRun(q, method, path, nil)
		if c.page.Run == nil || !c.page.Run.cancellable() {
			return
		}
		c.page.Run = nil
		method, path, body = "POST", path+"/cancel", struct{}{}
	}
	c.exchangeRun(q, method, path, body)
}

// В пути отмены только номер запуска. До отправки команды проверяем,
// что он всё ещё активен и принадлежит именно этому ролику.
func (c *call) exchangeRun(q Query, method, path string, body any) {
	var result struct{ Run Run }
	if !c.exchange(method, path, body, &result) {
		return
	}
	run := result.Run
	if !run.valid() || run.ProjectID != q.ID || (q.Kind != "build" && run.ID != q.RunID) {
		c.page.Error = "invalid"
		return
	}
	c.page.Run = &run
}

// Успешная вставка меняет редакцию и источник именно у выбранной сцены.
// В ответе обязателен опубликованный артефакт, доступный независимо от библиотеки.
func (p Project) recorded(q Query) bool {
	for _, scene := range p.Scenes {
		if scene.ID == q.SceneID {
			return p.Revision > q.Revision && scene.AudioSource.Kind == "recorded" && scene.Audio != nil
		}
	}
	return false
}

// Handle отделяет автономный режим до входа в транспорт. Реальный запрос
// не подставляет демонстрационных данных ни при каком сетевом отказе.
func Handle(ctx context.Context, port int, q Query) Page {
	if !q.valid() {
		return Page{Error: "invalid"}
	}
	if port == 0 {
		return example(q)
	}
	c := call{ctx: ctx, port: port}
	switch q.Kind {
	case "list":
		c.overview()
	case "voices":
		c.voices()
	case "open":
		c.project("GET", q.ID, "", nil)
	case "prepare", "save":
		c.configure(q)
	case "scene":
		c.edit(q)
	case "attach":
		if c.project("POST", q.ID, "/scenes/"+q.SceneID+"/audio", map[string]any{
			"expectedRevision": q.Revision,
			"takeId":           q.TakeID,
		}) && !c.page.Project.recorded(q) {
			return Page{Error: "invalid"}
		}
	case "build", "poll", "cancel":
		c.run(q)
	case "frame":
		return frame(ctx, port, q)
	}
	return c.page
}
