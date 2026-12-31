package chat

import (
	"strconv"
	"strings"
)

// MaxLiveSteps ограничивает окно живых шагов в памяти ядра тем же числом,
// что и серверная лента. Вытеснение считается, чтобы не выдавать остаток за полный отчёт.
const MaxLiveSteps = 400

// Current называет вызов, результата которого ещё не было: имя инструмента,
// публичный заголовок и путь к файлу, когда сервер их опубликовал.
type Current struct {
	Name   string `json:"name"`
	Detail string `json:"detail"`
	Path   string `json:"path"`
}

// TurnOutput показывает объём вывода всего хода. Оценка может уменьшиться
// после замера. Ноль означает, что пока нечего показывать.
type TurnOutput struct {
	Tokens           int64 `json:"tokens,omitempty"`
	TokensIsEstimate bool  `json:"tokensIsEstimate,omitempty"`
}

// Turn — публичный снимок идущего хода для индикатора. Строки пояснений и действия
// имеют ту же проекцию, что у сохранённого ответа, поэтому лента хода строится
// одной и той же сводкой HistoryProjection. StartedAt — местное время старта,
// когда событие приходило в окно; ноль означает, что старт не наблюдался.
// Steps растёт с каждым принятым шагом: окно пересобирает модель лишь после изменения.
type Turn struct {
	TurnOutput
	RunID     string       `json:"runId,omitempty"`
	Rows      []HistoryRow `json:"rows"`
	Actions   []Action     `json:"actions"`
	Current   *Current     `json:"current,omitempty"`
	StartedAt int64        `json:"startedAt"`
	Steps     int          `json:"steps"`
}

// Window держит скользящее окно видимых шагов одного запуска и помнит,
// какие вызовы ещё не получили результата.
type Window struct {
	steps   []Step
	pending []string
	dropped int
	seen    map[string]bool
}

// stepKey отличает повтор события от содержательного обновления шага с тем же
// идентификатором и временем: поздний патч или уточнение результата должны дойти
// до строки, а точная копия не создаёт второй записи.
func stepKey(step Step) string {
	ok, exit := "", ""
	if step.OK != nil {
		ok = strconv.FormatBool(*step.OK)
	}
	if step.ExitCode != nil {
		exit = strconv.Itoa(*step.ExitCode)
	}
	return strings.Join([]string{
		step.Kind, step.ID, strconv.FormatInt(step.At, 10), step.Name, step.Title,
		step.commandPolicy(),
		step.shellCommand(),
		step.Sub, step.ImagePath, step.Text, string(step.Files), string(step.Changes), string(step.Diff),
		ok, exit, strconv.FormatBool(step.Truncated), strconv.Itoa(step.Dropped),
	}, "|")
}

// Add принимает шаг в том порядке, что даёт поток событий. Один и тот же шаг
// может прийти и в снимке запуска, и событием потока: точный повтор отбрасывается,
// а обновление с тем же id и временем сохраняется. Серверный счётчик вытеснения
// складывается с собственным, служебные шаги без показа не хранятся.
func (w *Window) Add(step Step) {
	if step.ID != "" || (step.At > 0 && step.commandPolicy() != "") {
		key := stepKey(step)
		if w.seen[key] {
			return
		}
		if w.seen == nil || len(w.seen) > 4*MaxLiveSteps {
			// Достаточно помнить недавние доставки: старые шаги уже вытеснены из окна.
			w.seen = make(map[string]bool)
		}
		w.seen[key] = true
	}
	switch step.Kind {
	case "tool":
		// Сохраняем источник до сокращения публичных подписей. Данные картинки
		// не должны попасть в подсказку текущего действия.
		if step.ImagePath == "" && imageTool(step.Name) {
			step.ImagePath = actionImage(step)
		}
		if encodedImage(strings.TrimSpace(step.Sub)) {
			step.Sub = ""
		}
		step.Title = step.Detail()
		step.Sub = cut(step.Sub, 1024)
		// Уточнение вызова приходит тем же идентификатором позже по времени:
		// как и серверная лента, храним обе записи, сводка оставит время первой.
		known := w.indexOf(step.ID) >= 0
		w.steps = append(w.steps, step)
		if step.ID != "" && !known {
			w.pending = append(w.pending, step.ID)
		}
	case "res":
		w.steps = append(w.steps, step)
		for i, id := range w.pending {
			if id == step.ID {
				w.pending = append(w.pending[:i], w.pending[i+1:]...)
				break
			}
		}
	case "text":
		if step.Text = cut(step.Text, 4000); step.Text != "" {
			w.steps = append(w.steps, step)
		}
	case "note":
		if step.Truncated && step.Dropped > 0 {
			w.dropped += step.Dropped
		} else if reason := step.commandPolicy(); reason != "" {
			w.steps = append(w.steps, Step{
				Kind:       "note",
				Label:      "commandPolicy",
				ReasonCode: reason,
				At:         step.At,
			})
		}
	default:
		return
	}
	w.trim()
}

// indexOf находит сохранённый вызов по идентификатору или возвращает -1.
func (w *Window) indexOf(id string) int {
	if id == "" {
		return -1
	}
	for i := len(w.steps) - 1; i >= 0; i-- {
		if w.steps[i].Kind == "tool" && w.steps[i].ID == id {
			return i
		}
	}
	return -1
}

// trim вытесняет старейшие шаги ради свежего хвоста, как серверная лента.
func (w *Window) trim() {
	if len(w.steps) <= MaxLiveSteps {
		return
	}
	w.dropped += len(w.steps) - MaxLiveSteps
	w.steps = append([]Step(nil), w.steps[len(w.steps)-MaxLiveSteps:]...)
	kept := make([]string, 0, len(w.pending))
	for _, id := range w.pending {
		for _, step := range w.steps {
			if step.Kind == "tool" && step.ID == id {
				kept = append(kept, id)
				break
			}
		}
	}
	w.pending = kept
}

// Snapshot собирает тот же набор строк и действий, что окно истории, и
// называет последний вызов без результата. Пояснения получают runId и blockId
// текстового шага, поэтому сводка ставит их на места якорей. Счётчик вытеснения
// идёт первым действием, как серверная метка в сохранённой ленте.
func (w *Window) Snapshot(runID string, startedAt int64) Turn {
	turn := Turn{
		RunID:     runID,
		Rows:      []HistoryRow{},
		StartedAt: startedAt,
		Steps:     len(w.steps) + w.dropped,
	}
	for _, step := range w.steps {
		if step.Kind != "text" {
			continue
		}
		turn.Rows = append(turn.Rows, HistoryRow{
			Role:         "assistant",
			Text:         step.Text,
			SentAt:       step.At,
			RunID:        runID,
			BlockID:      step.ID,
			Intermediate: true,
			Files:        []string{},
			Actions:      []Action{},
		})
	}
	turn.Actions = actions(w.steps, true)
	if w.dropped > 0 {
		turn.Actions = append([]Action{{Dropped: w.dropped}}, turn.Actions...)
	}
	if current := w.current(); current != nil {
		turn.Current = current
	}
	return turn
}

// current называет последний вызов без результата. Вызов без идентификатора
// считается текущим, пока он не сменён следующим шагом: его итог не сопоставить.
func (w *Window) current() *Current {
	lastPending := len(w.pending) > 0
	if n := len(w.steps); n > 0 && w.steps[n-1].Kind == "tool" &&
		(w.steps[n-1].ID == "" || lastPending && w.pending[len(w.pending)-1] == w.steps[n-1].ID) {
		step := w.steps[n-1]
		return &Current{Name: step.Name, Detail: step.Detail(), Path: step.Sub}
	}
	if len(w.pending) == 0 {
		return nil
	}
	id := w.pending[len(w.pending)-1]
	for i := len(w.steps) - 1; i >= 0; i-- {
		if w.steps[i].Kind == "tool" && w.steps[i].ID == id {
			return &Current{Name: w.steps[i].Name, Detail: w.steps[i].Detail(), Path: w.steps[i].Sub}
		}
	}
	return nil
}
