package settings

import (
	"context"
	"encoding/json"
	"strconv"
	"time"
)

const storageFolders = storagePath + "/folders"

var storageCategory = oneOf("temporary", "cache", "interrupted", "completed")

type storageProgress struct {
	Kind      string `json:"kind"`
	Status    string `json:"status"`
	Processed int    `json:"processed"`
	Scanned   int    `json:"scannedFiles"`
	Skipped   int    `json:"skipped"`
	Errors    int    `json:"errors"`
	Bytes     int64  `json:"bytes"`
}

type storageInventory struct {
	Measured int64 `json:"measuredAt"`
	Stale    bool  `json:"stale"`
	Parts    *struct {
		Results   int64 `json:"results"`
		Temporary int64 `json:"temporary"`
		Cache     int64 `json:"cache"`
		Other     int64 `json:"other"`
	} `json:"parts"`
	Projects []struct {
		ID    string `json:"id"`
		Bytes int64  `json:"bytes"`
	} `json:"projects"`
	Areas []struct {
		Kind    string `json:"kind"`
		Bytes   *int64 `json:"bytes"`
		Partial bool   `json:"partial"`
	} `json:"areas"`
}

type storageSummary struct {
	PreviewBusy bool              `json:"previewBusy"`
	Inventory   *storageInventory `json:"inventory"`
	Active      *storageProgress  `json:"active"`
	Latest      *storageProgress  `json:"latestCleanup"`
	Maintenance *struct {
		At          int64 `json:"at"`
		Cleaned     int   `json:"cleaned"`
		Interrupted int   `json:"interruptedCleaned"`
		Skipped     int   `json:"skipped"`
		Errors      int   `json:"errors"`
		Removed     int64 `json:"removedBytes"`
		Pressure    bool  `json:"pressure"`
		Shortfall   bool  `json:"shortfall"`
	} `json:"maintenance"`
}

// Сводка не запускает обход диска. Абсолютные пути, текущие имена файлов
// и список названий чатов не нужны для показа общего объёма.
func readStorageSummary(ctx context.Context, port int) Reply {
	raw, reason := exchange(ctx, port, "GET", storagePath, nil)
	if reason != "" {
		return failure(reason)
	}
	var summary *storageSummary
	if json.Unmarshal(raw, &summary) != nil || summary == nil {
		return failure("invalid")
	}

	return Reply{Info: summary}
}

// Ноль оставляет прежние правила для временных данных и прерванных ходов.
// Удалить завершённый запуск с результатами без срока нельзя.
func storageAge(q Query) (int64, bool) {
	raw, present := q.Input["days"]
	if !present {
		raw = "0"
	}
	days, err := strconv.Atoi(raw)
	if err != nil || strconv.Itoa(days) != raw || days < 0 || days > 3650 {
		return 0, false
	}
	if days == 0 && q.Target == "interrupted" {
		return time.Hour.Milliseconds(), true
	}
	return int64(days) * (24 * time.Hour).Milliseconds(), days > 0 || q.Target != "completed"
}

// Две категории удаляют папку целиком. Их различают режим снимка
// и возраст, которые сервер возвращает при каждом опросе.
func storageChoice(category string) string {
	if category == "interrupted" || category == "completed" {
		return "remove"
	}
	return category
}

// Номера относятся к одному серверному снимку. Дубликат мог бы
// изменить показанное количество, поэтому отвергаем весь набор.
func validFolderIDs(ids []int) bool {
	if len(ids) == 0 || len(ids) > 5000 {
		return false
	}
	seen := map[int]bool{}
	for _, id := range ids {
		if id <= 0 || seen[id] {
			return false
		}
		seen[id] = true
	}

	return true
}

// Код связывает состав и состояние папок с действием. До согласия
// пользователя получаем лишь оценку, даже если доступен один запуск.
func storagePlan(ctx context.Context, port int, q Query, progress storageProgress) Reply {
	body := fields{"previewId": q.ID, "category": q.Target}
	raw, reason := exchange(ctx, port, "POST", storageFolders+"/plan", body)
	if reason != "" {
		return failure(reason)
	}

	var plan struct {
		PreviewID, Action, Confirmation string
		IDs                             []int
		Reclaimable, Files              *int64
	}
	if json.Unmarshal(raw, &plan) != nil || plan.PreviewID != q.ID ||
		plan.Action != storageChoice(q.Target) || plan.IDs == nil {
		return failure("invalid")
	}
	if len(plan.IDs) == 0 {
		return Reply{Info: progress}
	}
	if !validFolderIDs(plan.IDs) || !reviewID(plan.Confirmation) ||
		plan.Reclaimable == nil || *plan.Reclaimable < 0 || plan.Files == nil || *plan.Files < 0 {
		return failure("invalid")
	}

	ids, _ := json.Marshal(plan.IDs)
	return Reply{Info: progress, Values: fields{
		"count":        len(plan.IDs),
		"files":        *plan.Files,
		"bytes":        *plan.Reclaimable,
		"ids":          string(ids),
		"confirmation": plan.Confirmation,
	}}
}

// Один опрос не держит соединение на весь обход. Сверяем тип задания
// и режим проверки, чтобы старый ответ не открыл новое подтверждение.
func storagePoll(ctx context.Context, port int, q Query, age int64) Reply {
	raw, reason := exchange(ctx, port, "GET", storagePath+"/operations/"+q.ID, nil)
	if reason != "" {
		return failure(reason)
	}

	var page struct {
		Operation struct {
			storageProgress
			ID, Scope, Action string
			Interrupted       bool
			OlderThanMs       int64
		}
	}
	if json.Unmarshal(raw, &page) != nil {
		return failure("invalid")
	}
	op := page.Operation
	if op.ID != q.ID || op.Kind != q.Step || op.Bytes < 0 || op.Processed < 0 ||
		!oneOf("working", "done", "partial", "interrupted", "error")(op.Status) {
		return failure("invalid")
	}
	if q.Step != "inventory" && (op.Scope != "runs" || op.Interrupted != (q.Target == "interrupted") ||
		op.OlderThanMs != age || op.Action != storageChoice(q.Target)) {
		return failure("invalid")
	}
	if q.Step == "preview" && (op.Status == "done" || op.Status == "partial") {
		return storagePlan(ctx, port, q, op.storageProgress)
	}
	return Reply{Info: op.storageProgress}
}

// Сервер выдаёт новый идентификатор только после допуска задания. Если
// результат удаления неизвестен, повтор запроса не выполняется.
func startStorage(ctx context.Context, port int, path string, body fields) Reply {
	raw, reason := exchange(ctx, port, "POST", path, body)
	if reason != "" {
		return mutationError(reason)
	}
	var answer struct{ OperationID string }
	if json.Unmarshal(raw, &answer) != nil || !jobID(answer.OperationID) {
		return mutationError("invalid")
	}
	return Reply{Operation: answer.OperationID}
}

// Сервер получает действие и срок до обхода, чтобы читать только выбранные папки.
// Без фильтра у прерванных запусков сохраняется серверный минимум в один час.
func storageAction(ctx context.Context, port int, q Query) Reply {
	if q.Action == "inventory" {
		return startStorage(ctx, port, storagePath+"/inventory", fields{})
	}
	if q.Action == "poll" && q.Step == "inventory" && jobID(q.ID) {
		return storagePoll(ctx, port, q, 0)
	}

	age, valid := storageAge(q)
	if q.Action != "release" && !valid {
		return failure("invalid")
	}
	if q.Action == "preview" && storageCategory(q.Target) {
		body := fields{"scope": "runs", "action": storageChoice(q.Target)}
		if q.Target == "interrupted" {
			body["interrupted"] = true
		}
		if age >= (24 * time.Hour).Milliseconds() {
			body["olderThanMs"] = age
		}
		return startStorage(ctx, port, storageFolders+"/previews", body)
	}
	if !jobID(q.ID) {
		return failure("invalid")
	}

	switch q.Action {
	case "release":
		_, reason := exchange(ctx, port, "POST", storageFolders+"/release", fields{"previewId": q.ID})
		return Reply{Error: reason}
	case "poll":
		if oneOf("preview", "cleanup")(q.Step) && storageCategory(q.Target) {
			return storagePoll(ctx, port, q, age)
		}
	case "cleanup":
		var ids []int
		code := q.Input["confirmation"]
		if storageCategory(q.Target) && q.Input["acceptLoss"] == "yes" && reviewID(code) &&
			json.Unmarshal([]byte(q.Input["ids"]), &ids) == nil && validFolderIDs(ids) {
			return startStorage(ctx, port, storageFolders+"/cleanups", fields{
				"previewId":    q.ID,
				"action":       storageChoice(q.Target),
				"ids":          ids,
				"confirmation": code,
				"acceptLoss":   true,
			})
		}
	}
	return failure("invalid")
}
