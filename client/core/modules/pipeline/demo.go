package pipeline

import (
	_ "embed"
	"encoding/json"
	"slices"
	"strconv"
	"sync"
	"time"

	"grigdesk.local/tools/client/core/catalog"
)

//go:embed demo.json
var examples []byte

type fixture struct {
	Stages     []Node
	Materials  map[string]material
	Stall      Stall
	Discussion Discussion
}

type material struct {
	Documents map[string]string
	Files     []File
	Branch    string
	Active    string
}

type practice struct {
	catalog.Task
	Source   string
	Nodes    []Node
	Edges    []Edge
	Attempt  string
	Work     int64
	Step     int
	State    string
	At       time.Time
	Revision int
	Messages []Message
	Settings map[string]RunnerOptions
}

var demoMu sync.Mutex
var demo = sync.OnceValue(examplesAtStart)
var launched []*practice

// StartSample переводит на доску конвейера выбранную демонстрационную задачу.
// Пример останавливается на приёмке, чтобы можно было проверить решение человека.
func StartSample(task catalog.Task, source string, nodes []Node, edges []Edge) string {
	demoMu.Lock()
	defer demoMu.Unlock()

	if len(nodes) == 0 || slices.ContainsFunc(launched, func(job *practice) bool {
		return job.ID == task.ID && job.State != "archived"
	}) {
		return ""
	}
	job := &practice{
		Task:     task,
		Source:   source,
		Nodes:    nodes,
		Edges:    edges,
		Attempt:  catalog.SampleAttempt(len(demo()) + len(launched)),
		State:    "running",
		Revision: 1,
		At:       time.Now(),
	}
	for i, node := range nodes {
		if node.Kind == "human" {
			job.Step = i
			job.State = "waiting"
			break
		}
	}
	launched = append(launched, job)
	return job.Attempt
}

// Список задач и форма чата используют один каталог. Время остановок
// отсчитывается от запуска процесса, порт рабочего сервера не используется.
func examplesAtStart() []*practice {
	now := time.Now()
	var jobs []*practice
	for _, task := range catalog.Sample().Tasks {
		job := &practice{
			Task:     task,
			Attempt:  catalog.SampleAttempt(len(jobs)),
			State:    "running",
			Revision: 1,
		}
		switch task.ID {
		case "12":
			job.Step, job.State = 5, "waiting"
		case "24":
			job.Step, job.State = 2, "waiting"
		case "36":
			job.Step, job.State = 3, "stopped"
		case "51":
			job.Step = 2
		case "41":
			job.Step = 4
		case "29":
			job.Step, job.State = 6, "completed"
		}
		minutes := []int{8, 15, 4, 11, 2, 1, 32}
		work := []int64{2280, 353, 1314, 740, 1520, 67, 2413}
		job.Work = work[len(jobs)%len(work)]
		job.At = now.Add(-time.Duration(minutes[len(jobs)%len(minutes)]) * time.Minute)
		jobs = append(jobs, job)
	}
	return jobs
}

// Каждый ответ строится на новой копии примера. После освобождения
// блокировки сериализация страницы не пересекается с изменением прогона.
func example(q Query) Page {
	demoMu.Lock()
	defer demoMu.Unlock()

	var data fixture
	if json.Unmarshal(examples, &data) != nil {
		return Page{Error: "invalid"}
	}

	if q.Kind == "activity" {
		marks := map[string]Activity{}
		for _, job := range launched {
			if job.State == "archived" {
				continue
			}
			row, _ := job.view(data)
			if !row.Terminal {
				marks[job.Source+":"+job.ID] = row.Activity
			}
		}
		return Page{Activity: marks}
	}
	var rows []Row
	for _, job := range slices.Concat(launched, demo()) {
		if job.State == "archived" || q.Kind != "list" && job.ID != q.Task {
			continue
		}
		row, card := job.view(data)
		if q.Kind == "list" {
			rows = append(rows, row)
			continue
		}
		if q.Attempt != row.Attempt || q.Profile != row.Profile {
			return Page{Error: "expired"}
		}
		if q.Kind == "card" {
			return Page{Card: card}
		}
		if q.Revision != card.Revision {
			return Page{Error: "expired"}
		}
		return job.reply(q, data, card)
	}
	if q.Kind != "list" {
		return Page{Error: "invalid"}
	}
	return Page{Rows: rows}
}

// Состояния делятся между списком и маршрутом. Для второй задачи
// добавляем собственные ворота плана, чтобы проверить разную длину схем.
func (job *practice) view(data fixture) (Row, *Card) {
	nodes := slices.Clone(data.Stages)
	if job.Nodes != nil {
		nodes = slices.Clone(job.Nodes)
	} else if job.ID == "24" {
		nodes = slices.Insert(nodes, 2, Node{
			ID:    "gate_plan",
			Key:   "GATE_PLAN",
			Kind:  "human",
			Label: "Согласование",
		})
	}

	current := nodes[job.Step]
	row := Row{
		Activity: Activity{
			Stage: current.Key,
			State: job.State,
			Group: job.State,
		},
		ID:       job.ID,
		Title:    job.Title,
		Profile:  job.Profile,
		Route:    job.Route,
		Attempt:  job.Attempt,
		Live:     job.State == "running",
		Terminal: job.State == "completed",
		Since:    job.At.Format(time.RFC3339),
		Updated:  float64(job.At.UnixMilli()),
	}
	card := &Card{
		Nodes:    nodes,
		Current:  current.ID,
		Live:     row.Live,
		Route:    job.Route,
		Timing:   &Timing{WorkSec: job.Work},
		Revision: digest(job.ID + ":" + strconv.Itoa(job.Revision)),
		Closure:  &Closure{Kind: "close"},
	}
	if job.Nodes == nil && job.ID == "12" {
		card.Closure = &Closure{
			Kind: "down",
			Port: "4303",
		}
	} else if job.Nodes == nil && job.ID == "29" {
		card.Closure.Shared = true
	}

	switch job.State {
	case "completed":
		row.Group = "finished"
		card.Terminal = "completed"
	case "stopped":
		card.Command = "arbiter"
		card.Stall = &data.Stall
	case "waiting":
		card.Command = "gate"
	case "paused":
		card.Command = "resume"
		row.Group = "stopped"
	default:
		card.Command = "stop"
	}

	for i := range nodes {
		node := &nodes[i]
		node.Document = documentFor(node.ID)
		if job.Nodes == nil {
			node.Point = [2]float64{float64(i * 300), 0}
		}
		node.Status = "pending"
		if i < job.Step || row.Terminal {
			node.Status = "done"
			node.Rewind = node.Kind != "human" && node.Scope != "bootstrap"
		} else if i == job.Step {
			node.Status = map[string]string{
				"running": "run",
				"waiting": "wait",
				"stopped": "fail",
				"paused":  "paused",
			}[job.State]
			node.At = row.Since
			if node.Status == "fail" {
				node.Rewind = true
				node.Comment = data.Stall.Title
			}
		}
		if i >= job.Step && !row.Terminal {
			node.Dur = nil
			if node.Status != "fail" {
				node.Comment = ""
			}
		}
		if node.Kind == "agent" {
			node.Stage = node.Key
			job.sampleRunner(node)
		}
		row.Steps = append(row.Steps, node.Status)
		if i > 0 && job.Nodes == nil {
			card.Edges = append(card.Edges, Edge{
				From: nodes[i-1].ID,
				To:   node.ID,
			})
		}
	}
	if job.Nodes != nil {
		card.Edges = job.Edges
		return row, card
	}
	count := 0
	if job.ID == "12" {
		count = 1
	}
	card.Edges = append(card.Edges, Edge{
		From:  "review",
		To:    "implement",
		Back:  true,
		Count: count,
	})
	return row, card
}

// Пример повторяет разделение чтения и команды. Переход не заканчивает
// искусственно весь маршрут, после него виден новый активный этап.
func (job *practice) reply(q Query, data fixture, card *Card) Page {
	sample := data.Materials[job.ID]
	if job.Nodes != nil {
		sample = sampleResult(job)
	}
	switch q.Kind {
	case "runnerOptions", "runnerSave":
		return job.runnerExample(q, card)
	case "document":
		text := sample.Documents[q.Document]
		return Page{
			Text:  text,
			Basis: basisHash(text),
		}
	case "changes":
		diff := &Changes{Files: sample.Files}
		if sample.Branch != "" {
			diff.Branches = []string{sample.Branch}
		}
		for i := range diff.Files {
			file := &diff.Files[i]
			file.prepare()
			diff.Add += file.Add
			diff.Del += file.Del
		}
		return Page{Changes: diff}
	case "journal":
		log := &Journal{}
		for i, node := range card.Nodes[:job.Step+1] {
			at := job.At.Add(time.Duration(i-job.Step) * 4 * time.Minute)
			log.Tail = append(log.Tail, Event{
				TS:    at.Format(time.DateTime),
				Event: node.Label,
			})
		}
		if card.Live && sample.Active != "" {
			log.Live.Actions = []Action{{
				Name:   "Read",
				Desc:   sample.Active,
				Status: "done",
			}}
		}
		return Page{Journal: log}
	case "discussion":
		if card.Command != "arbiter" {
			return Page{Error: "expired"}
		}
		doc := data.Discussion
		doc.Messages = append(doc.Messages, job.Messages...)
		return Page{Discussion: &doc}
	}
	return job.apply(q, data, card, sample)
}

// Предпросмотр решений использует визит и отпечаток прочитанного отчёта.
// Возврат на исходную вкладку не повторяет подтверждённую команду.
func (job *practice) apply(q Query, data fixture, card *Card, sample material) Page {
	if !q.validCommand() {
		return Page{Error: "invalid"}
	}
	next := job.Step
	notice := "pipeResumed"
	state := "running"
	switch {
	case q.closing() && q.canClose(card):
		job.State = "archived"
		if q.Kind == "down" {
			return Page{Notice: "pipeStandRemoved"}
		}
		return Page{Notice: "pipeClosed"}
	case q.Kind == "stop" && card.Command == "stop":
		state, notice = "paused", "pipeStopped"
	case q.Kind == "resume" && card.Command == "resume":
		notice = "pipeStarted"
	case card.Command == "gate" && (q.Kind == "approve" || q.Kind == "reject"):
		node := card.Nodes[job.Step]
		if node.Key != q.Key || node.Document != q.Document ||
			q.Basis != basisHash(sample.Documents[q.Document]) {
			return Page{Error: "expired"}
		}
		next++
		if job.Nodes != nil {
			next, state = sampleDecision(card, node, q.Kind == "reject")
		} else if q.Kind == "reject" {
			next = 2
			if q.Key == "GATE_PLAN" {
				next = 1
			}
		}
	case card.Command == "arbiter" && q.Conversation == data.Discussion.ID && q.Decision != nil &&
		*q.Decision == *data.Discussion.Decision:
		if q.Kind == "discuss" {
			job.Messages = append(job.Messages, Message{
				Author: "human",
				Text:   q.Text,
			})
			return Page{Notice: "pipeQueued"}
		}
		if q.Kind == "apply" && q.Proposal == "locale" || q.Kind == "custom" && q.Target == "implement" {
			next = 2
		} else if q.Kind != "retry" || q.Target != "tests" {
			return Page{Error: "invalid"}
		}
	case q.Kind == "goto" && !card.Live && card.Terminal == "":
		next = slices.IndexFunc(card.Nodes, func(n Node) bool {
			return n.ID == q.Target && n.Key == q.Key && n.Rewind && (n.Kind != "code" || q.Text == "")
		})
	default:
		return Page{Error: "invalid"}
	}

	if next < 0 || next >= len(card.Nodes) {
		return Page{Error: "invalid"}
	}
	job.Step = next
	job.State = state
	job.Revision++
	job.At = time.Now()
	return Page{Notice: notice}
}

// Для новой задачи показываем синтетический отчёт. Материалы прежних
// попыток с совпадающим номером не относятся к этому запуску.
func sampleResult(job *practice) material {
	return material{
		Documents: map[string]string{
			"report": job.Title + "\n\nПроверки примера пройдены. Изменений в рабочей папке нет.",
			"plan":   "Проверить постановку и подготовить решение.",
			"diag":   "Найдена причина ошибки в демонстрационном примере.",
		},
	}
}

// В примере конечное подтверждение может завершать весь маршрут.
// При отказе выбираем только возврат, заданный у этого этапа.
func sampleDecision(card *Card, node Node, reject bool) (int, string) {
	for _, edge := range card.Edges {
		if edge.From == node.ID && edge.Back == reject {
			index := slices.IndexFunc(card.Nodes, func(item Node) bool {
				return item.ID == edge.To
			})
			return index, "running"
		}
	}
	return len(card.Nodes) - 1, "completed"
}
