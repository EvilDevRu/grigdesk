package settings

import (
	"context"
	"encoding/json"
	"regexp"
)

const storagePath = "/api/system/storage"
const storageSettingsPath = storagePath + "/settings"

var storageProjectID = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,40}$`)
var storageGiB = number(0, 1000000)
var storagePolicy = map[string]rule{
	"enabled":            boolean,
	"temporaryHours":     number(0, 24*3650),
	"resultDays":         number(0, 3650),
	"interruptedEnabled": boolean,
	"interruptedDays":    number(1, 3650),
	"highGiB":            storageGiB,
	"lowGiB":             storageGiB,
	"freeGiB":            storageGiB,
	"warnGiB":            storageGiB,
}

type storageCapacity struct {
	Free     int64 `json:"freeBytes"`
	Total    int64 `json:"totalBytes"`
	Measured int64 `json:"measuredAt"`
}

type storageInfo struct {
	Revision int64            `json:"revision"`
	Disk     *storageCapacity `json:"disk"`
}

type storageProject struct {
	ID    string `json:"id"`
	Title string `json:"title"`
}

// Все карточки используют единый черновик. Квоты разных проектов получают
// разные ключи, в том числе при совпадении их отображаемых названий.
func decodeStorage(raw []byte) Reply {
	var source struct {
		Revision              *int64
		Disk                  *storageCapacity
		ReserveGiB, MaxRunGiB any
		Policy                fields
		Projects              []struct {
			storageProject
			ProjectGiB, RunGiB any
		}
	}
	if json.Unmarshal(raw, &source) != nil || source.Revision == nil || *source.Revision < 0 ||
		source.Projects == nil || len(source.Policy) != len(storagePolicy) {
		return failure("invalid")
	}

	values := source.Policy
	values["reserveGiB"] = source.ReserveGiB
	values["maxRunGiB"] = source.MaxRunGiB
	titles := map[string]int{}
	for _, p := range source.Projects {
		titles[p.Title]++
	}

	items := make([]storageProject, 0, len(source.Projects))
	for _, p := range source.Projects {
		key := "projectGiB/" + p.ID
		if _, exists := values[key]; exists || !storageProjectID.MatchString(p.ID) {
			return failure("invalid")
		}
		if p.Title != "" && titles[p.Title] > 1 {
			p.Title = p.ID + " · " + p.Title
		}
		items = append(items, p.storageProject)
		values[key] = p.ProjectGiB
		values["runGiB/"+p.ID] = p.RunGiB
	}
	if !validStorage(values, items) {
		return failure("invalid")
	}

	info := storageInfo{Revision: *source.Revision, Disk: source.Disk}
	return Reply{Values: values, Info: info, Items: items}
}

// Совместные условия проверяются по итоговому черновику. Нулевой порог
// выключает соответствующее ограничение, границы объёма выключаются парой.
func validStorage(values fields, projects []storageProject) bool {
	if !storageGiB(values["reserveGiB"]) || !storageGiB(values["maxRunGiB"]) ||
		len(values) != len(storagePolicy)+2+2*len(projects) {
		return false
	}
	for key, valid := range storagePolicy {
		if !valid(values[key]) {
			return false
		}
	}
	high, low := values["highGiB"].(float64), values["lowGiB"].(float64)
	if high > 0 && low >= high || high == 0 && low != 0 {
		return false
	}
	for _, project := range projects {
		quota, run := values["projectGiB/"+project.ID], values["runGiB/"+project.ID]
		if !storageGiB(quota) || !storageGiB(run) || quota.(float64) > 0 && run.(float64) > quota.(float64) {
			return false
		}
	}
	return true
}

// В POST передаём общие настройки и только изменённые пары квот. Так сохраняются
// лимиты проектов, которых нет в текущем каталоге, и не передаются имена и пути.
func storageBody(page Reply, pending fields) fields {
	values := merged(page.Values, pending)
	projects := page.Items.([]storageProject)
	if !validStorage(values, projects) {
		return nil
	}

	policy := fields{}
	for key := range storagePolicy {
		policy[key] = values[key]
	}
	quotas := []fields{}
	for _, project := range projects {
		total, run := "projectGiB/"+project.ID, "runGiB/"+project.ID
		if pending[total] != nil || pending[run] != nil {
			quotas = append(quotas, fields{
				"id":         project.ID,
				"projectGiB": values[total],
				"runGiB":     values[run],
			})
		}
	}

	return fields{
		"revision":   page.Info.(storageInfo).Revision,
		"reserveGiB": values["reserveGiB"],
		"maxRunGiB":  values["maxRunGiB"],
		"policy":     policy,
		"projects":   quotas,
	}
}

// Изменение срока может повлиять на уже сохранённые результаты. Сверяем
// ревизию всей политики и проверяем фактически записанные поля после ответа.
func storageSettings(ctx context.Context, port int, q Query) Reply {
	raw, reason := exchange(ctx, port, "GET", storageSettingsPath, nil)
	if reason != "" {
		return failure(reason)
	}
	page := decodeStorage(raw)
	if page.Error != "" || q.Kind == "read" {
		return page
	}

	pending, ok := compare(page.Values, q.Before, q.Patch)
	if !ok || len(pending) > 0 && page.Info.(storageInfo).Revision != q.Revision {
		page.Error = "settingsConflict"
		return page
	}
	if len(pending) == 0 {
		return page
	}
	body := storageBody(page, pending)
	if body == nil {
		return failure("prefStorageInvalid")
	}

	raw, reason = exchange(ctx, port, "POST", storageSettingsPath, body)
	if reason != "" {
		return mutationError(reason)
	}
	result := decodeStorage(raw)
	if result.Error != "" {
		return mutationError(result.Error)
	}
	if missing, ok := compare(result.Values, q.Before, q.Patch); !ok || len(missing) > 0 {
		result.Error = "settingsNotSaved"
	}
	return result
}
