package showcase

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"sync"
	"time"
)

// Автономный пример проходит тот же путь карточки, правок и опроса.
// Он не обращается к трекеру, браузеру, облаку, сети или файлам пользователя.
type studio struct {
	projects []Project
	runs     []Run
	targets  []Option
}

var demo = sync.OnceValue(newStudio)
var lock sync.Mutex

func now() string {
	return time.Now().UTC().Format(time.RFC3339)
}

// Для двух разных досок доступны отдельные варианты песочницы. Совпадение
// номера вторичной задачи само по себе не приводит к выбору стенда.
func newStudio() *studio {
	s := &studio{targets: []Option{
		{Ref: Ref{"sandbox", "1790"}, Profile: "shop", Label: "Магазин · 1790", Status: "ready"},
		{Ref: Ref{"project", "shop"}, Profile: "shop", Label: "Витрина", Status: "ready"},
		{Ref: Ref{"sandbox", "1837"}, Profile: "shop", Label: "Витрина · 1837", Status: "ready"},
		{Ref: Ref{"sandbox", "1842"}, Profile: "shop", Label: "Магазин · 1842", Status: "blocked",
			Reason: "Песочница остановлена"},
	}}
	s.apply(Query{Kind: "prepare", Form: &Form{
		Title: "Как вернуться к подборке товаров", Target: &s.targets[1].Ref, TaskID: "1842",
		Note:     "Покажите покупателю, как вернуться к списку с теми же фильтрами.",
		VoiceRef: "demo:irina",
	}})
	s.apply(Query{Kind: "save", Form: &Form{
		Title: "Скидка при оформлении доставки", Target: &s.targets[0].Ref,
		Note: "Покажите, где увидеть скидку до подтверждения заказа.",
	}})
	return s
}

// Не выдаём ссылки на изменяемые коллекции за пределы блокировки:
// JSON для моста может кодироваться одновременно с очередным опросом.
func example(q Query) Page {
	lock.Lock()
	defer lock.Unlock()
	raw, _ := json.Marshal(demo().apply(q))
	var page Page
	if json.Unmarshal(raw, &page) != nil {
		return Page{Error: "invalid"}
	}
	return page
}

// Данные для поиска и редактора получаются из одной модели. Состояние
// ролика меняется только по действиям человека в этом процессе.
func (s *studio) list() Page {
	out := Overview{Projects: []Summary{}, Targets: s.targets, Runs: s.runs}
	out.Limits.Seconds = 180
	for _, p := range s.projects {
		row := Summary{ID: p.ID, Title: p.Title, UpdatedAt: p.UpdatedAt, SceneCount: len(p.Scenes), State: "draft"}
		if p.Target != nil {
			row.TargetLabel = p.Target.Scope.Label
		}
		if len(p.Scenes) > 0 {
			row.State = "ready"
		}
		if p.Final != nil && p.Final.Current {
			row.HasFinal = true
			row.State = "done"
		}
		for _, run := range s.runs {
			if run.ProjectID == p.ID && run.State == "running" {
				row.State = "building"
			}
		}
		out.Projects = append(out.Projects, row)
	}
	slices.Reverse(out.Projects)
	return Page{Overview: &out}
}

// Пример специально ограничен тремя шагами, живую модель он не вызывает.
// Меняя поля, можно увидеть устаревание результата и заново собрать макет.
func draftScenes(p *Project) []Scene {
	texts := []Edit{
		{Title: "Открыть страницу", Narration: p.Title + ". Откройте нужную страницу."},
		{Title: "Проверить изменения", Narration: "Посмотрите, какие данные появились в карточке."},
		{Title: "Посмотреть итог", Narration: "Проверьте результат перед подтверждением."},
	}
	if p.Ref.ID == "1790" {
		texts = []Edit{
			{Title: "Открыть корзину", Narration: "Перейдите из корзины к оформлению заказа."},
			{Title: "Выбрать доставку", Narration: "Выберите способ доставки. Рядом с ценой появится скидка."},
			{Title: "Проверить сумму", Narration: "В итоговой сумме скидка уже учтена."},
		}
	} else if strings.Contains(p.Title, "подборке") {
		texts = []Edit{
			{Title: "Задать фильтры", Narration: "Выберите нужную категорию и диапазон цен."},
			{Title: "Открыть товар", Narration: "Перейдите в карточку товара, чтобы узнать подробности."},
			{Title: "Вернуться в каталог", Narration: "Нажмите «Назад». Все выбранные фильтры сохранятся."},
		}
	}
	scenes := []Scene{}
	for i, edit := range texts {
		edit.ID = fmt.Sprintf("scene-%010x", i+1)
		edit.Subtitle = edit.Narration
		scene := Scene{Edit: edit, Order: i + 1, Screen: "shop", Continues: i > 0}
		scene.Actions = []Action{{Kind: "highlight", TargetID: edit.Title}}
		if p.Ref.ID == "1790" && i == 1 {
			scene.Actions = []Action{
				{Kind: "click", TargetID: "Курьерская доставка"},
				{Kind: "waitVisible", TargetID: "Скидка постоянного клиента"},
				{Kind: "highlight", TargetID: "Итоговая стоимость доставки"},
			}
		}
		scene.AudioSource.Kind = "tts"
		scenes = append(scenes, scene)
	}
	return scenes
}

// Возвращаем именно сохранённую карточку для правки внутри блокировки.
// Внешний код получает независимую копию после сериализации ответа.
func (s *studio) find(id string) *Project {
	for i := range s.projects {
		if s.projects[i].ID == id {
			return &s.projects[i]
		}
	}
	return nil
}

// Сначала проверяем всю форму. Заблокированная цель и отказ от замены
// сценария не должны менять предыдущее содержимое демонстрационной карточки.
func (s *studio) configure(p *Project, q Query) Page {
	form := q.Form
	var target *Target
	if form.Target != nil {
		for _, item := range s.targets {
			if item.Ref == *form.Target && item.Status == "ready" {
				target = &Target{Status: "ready"}
				target.Scope.Label = item.Label
				target.Scope.Profile = item.Profile
				target.Scope.Revision = "demo"
				target.Scope.Capabilities = []string{"record"}
				target.Scope.Environment = "isolated-demo"
			}
		}
		if target == nil {
			return Page{Error: "filmTargetMissing"}
		}
	}
	if q.Kind == "prepare" && p != nil && len(p.Scenes) > 0 && !q.Replace {
		return Page{Error: "filmConfirmReplace"}
	}
	if p == nil {
		id := fmt.Sprintf("%016x", len(s.projects)+1)
		s.projects = append(s.projects, Project{Version: 2, ID: id, Scenes: []Scene{}})
		p = s.find(id)
	}
	p.Title, p.Source = strings.TrimSpace(form.Title), form.source()
	if target != nil {
		ref := *form.Target
		p.Ref, p.Target = &ref, target
	}
	p.Voice, p.Pace = form.VoiceRef, form.Pace
	if q.Kind == "prepare" {
		p.ScriptSource = p.Source
		p.Scenes = draftScenes(p)
	}
	return changed(p)
}

// Сохраняем старое видео после любого изменения входов в деморежиме.
// Человек увидит его как предыдущую версию вплоть до новой сборки.
func changed(p *Project) Page {
	p.Revision++
	p.UpdatedAt = now()
	if p.Final != nil {
		p.Final.Current = false
	}
	return Page{Project: p}
}

// В примере прогресс продвигается при опросе. Файла результата нет,
// интерфейс явно обозначает этот режим и не предлагает его скачивать.
func (s *studio) watch(p *Project, q Query) Page {
	if q.Kind == "build" {
		if len(p.Scenes) == 0 || !sameSource(p.Source, p.ScriptSource) {
			return Page{Error: "filmNeedScript"}
		}
		id := fmt.Sprintf("b%015x", len(s.runs)+1)
		run := Run{ID: id, ProjectID: p.ID, State: "running", Stage: "preflight"}
		s.runs = append(s.runs, run)
		return Page{Run: &run}
	}
	stages := []string{"preflight", "voice-and-alignment", "record-if-needed", "timeline-and-assemble", "done"}
	for i := range s.runs {
		run := &s.runs[i]
		if run.ID != q.RunID || run.ProjectID != p.ID {
			continue
		}
		if run.State == "running" {
			run.Sequence++
			if q.Kind == "cancel" {
				run.State = "cancelled"
			} else {
				run.Stage = stages[run.Sequence]
				if run.Stage == "done" {
					run.State = "succeeded"
					p.Revision++
					p.UpdatedAt = now()
					p.Final = &Final{Current: true, BuiltAt: now(),
						Video: Artifact{ID: "final-000000000001", Kind: "final", Size: 1}}
				}
			}
		}
		return Page{Run: run}
	}
	return Page{Error: "expired"}
}

// Для существующих проектов проверяем владельца и редакцию так же,
// как при работе через HTTP. Обновление одной сцены не заменяет соседние.
func (s *studio) apply(q Query) Page {
	p := s.find(q.ID)
	if q.ID != "" && p == nil {
		return Page{Error: "expired"}
	}
	if p != nil && q.Revision > 0 && p.Revision != q.Revision {
		return Page{Error: "filmConflict", Project: p}
	}
	switch q.Kind {
	case "list":
		return s.list()
	case "voices":
		return Page{Voices: []Voice{
			{ID: "demo:irina", Name: "Ирина", Engine: "Piper", Language: "ru", Pace: true},
			{ID: "demo:alex", Name: "Alex", Engine: "Piper", Language: "en", Pace: true},
		}}
	case "save", "prepare":
		return s.configure(p, q)
	case "open":
		return Page{Project: p}
	case "scene":
		for i := range p.Scenes {
			if p.Scenes[i].ID == q.Edit.ID {
				p.Scenes[i].Edit = *q.Edit
				return changed(p)
			}
		}
	case "build", "poll", "cancel":
		return s.watch(p, q)
	}
	return Page{Error: "invalid"}
}
