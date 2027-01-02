//go:build linux && !android

package settings

import (
	"strings"
	"testing"
)

const storageDocument = `{
	"revision":4, "reserveGiB":2, "maxRunGiB":1, "dataHome":"HIDDEN",
	"policy":{"enabled":true, "interruptedEnabled":false,"interruptedDays":7,"resultDays":90,
		"temporaryHours":24,"highGiB":80,"lowGiB":60,"freeGiB":50,"warnGiB":10},
	"projects":[{"id":"one","title":"One","projectGiB":5,"runGiB":1,"root":"HIDDEN"},
		{"id":"two","title":"Two","projectGiB":0,"runGiB":0}],
	"disk":{"freeBytes":8,"totalBytes":10,"path":"HIDDEN"}
}`

const storageTestID = "00000000-0000-4000-8000-000000000042"
const acceptedStorage = `{"operationId":"` + storageTestID + `"}`

// Сохраняются только квоты, для которых открыт черновик. Общее включение
// и срок прерванных не теряются при редактировании обычного лимита.
func TestStorageWrite(t *testing.T) {
	read := get(storageSettingsPath, storageDocument)
	q := Query{Kind: "read", Resource: "storage"}
	result := run(t, q, read)
	expect(t, result, "")
	if result.Values["projectGiB/one"] != float64(5) || result.Info.(storageInfo).Revision != 4 {
		t.Fatal(result)
	}

	q.Kind = "write"
	q.Revision = 4
	q.Before = result.Values
	q.Patch = fields{"runGiB/one": float64(3), "interruptedEnabled": true}
	next := strings.NewReplacer(`"revision":4`, `"revision":5`, `"runGiB":1`, `"runGiB":3`,
		`"interruptedEnabled":false`, `"interruptedEnabled":true`).Replace(storageDocument)
	body := `{
		"revision":4,"reserveGiB":2,"maxRunGiB":1,
		"policy":{"enabled":true,"interruptedEnabled":true,"interruptedDays":7,"resultDays":90,
			"temporaryHours":24,"highGiB":80,"lowGiB":60,"freeGiB":50,"warnGiB":10},
		"projects":[{"id":"one","projectGiB":5,"runGiB":3}]
	}`
	expect(t, run(t, q, read, send("POST", storageSettingsPath, body, next)), "")
	expect(t, run(t, q, get(storageSettingsPath, next)), "")
	expect(t, run(t, q, read, send("POST", storageSettingsPath, body, storageDocument)), "settingsNotSaved")
	changed := send("POST", storageSettingsPath, body, `{"error":"stale-limits"}`)
	changed.status = 409
	expect(t, run(t, q, read, changed), "settingsConflict")

	q.Revision = 3
	expect(t, run(t, q, read), "settingsConflict")
	q.Revision = 4
	for _, patch := range []fields{
		{"projectGiB/one": float64(-1)}, {"runGiB/one": float64(6)}, {"lowGiB": float64(80)},
		{"highGiB": float64(0)}, {"temporaryHours": float64(1.5)}, {"interruptedDays": float64(0)},
		{"interruptedEnabled": "true"}, {"resultDays": float64(3651)}, {"maxRunGiB": nil},
	} {
		q.Patch = patch
		expect(t, run(t, q, read), "prefStorageInvalid")
	}
}

// Проверяем несовместимый сервер и отсутствие путей в ответах окна.
// Старый API чтения диска не подменяет собой недостающие настройки.
func TestStorageReading(t *testing.T) {
	q := Query{Kind: "read", Resource: "storage"}
	old := get(storageSettingsPath, `{"message":"HIDDEN"}`)
	old.status = 404
	expect(t, run(t, q, old), "prefStorageUnavailable")
	expect(t, run(t, q, get(storageSettingsPath, `{}`)), "invalid")

	for _, key := range []string{`"revision":4,`, `"resultDays":90,`, `"maxRunGiB":1,`} {
		incomplete := strings.Replace(storageDocument, key, "", 1)
		expect(t, run(t, q, get(storageSettingsPath, incomplete)), "invalid")
	}

	duplicates := strings.Replace(storageDocument, "Two", "One", 1)
	projectPage := run(t, q, get(storageSettingsPath, duplicates))
	expect(t, projectPage, "")
	items := projectPage.Items.([]storageProject)
	if items[0].Title == items[1].Title || items[0].ID != "one" || items[1].ID != "two" {
		t.Fatal(items)
	}

	q.Resource = "storageSummary"
	summary := `{"machine":"HIDDEN","inventory":{"measuredAt":7,"projects":[{"title":"HIDDEN"}],
		"parts":{"results":77},"areas":[{"kind":"artifacts","bytes":77,"path":"HIDDEN"}]},
		"maintenance":{"at":3,"cleaned":2,"interruptedCleaned":1,"removedBytes":99},
		"latestCleanup":{"current":"HIDDEN","processed":3},"active":null}`
	reply := run(t, q, get(storagePath, summary))
	expect(t, reply, "")
	shot := reply.Info.(*storageSummary)
	if shot.Inventory.Parts.Results != 77 || shot.Maintenance.Interrupted != 1 || shot.Latest.Processed != 3 {
		t.Fatal(shot)
	}

	busy := run(t, q, get(storagePath, `{"active":null,"previewBusy":true}`))
	expect(t, busy, "")
	if status := busy.Info.(*storageSummary); !status.PreviewBusy || status.Active != nil {
		t.Fatal(status)
	}
}

// Недоступный снимок и изменение папок требуют разных подсказок.
// Повтор до завершения чужого расчёта сообщает о занятости хранилища.
func TestStoragePreviewErrors(t *testing.T) {
	q := Query{Kind: "action", Resource: "storage", Target: "temporary", Step: "preview"}
	q.Action = "poll"
	q.ID = storageTestID
	lost := get(storagePath+"/operations/"+q.ID, `{"error":"not-found"}`)
	lost.status = 404
	expect(t, run(t, q, lost), "prefStoragePreviewLost")

	q.Action = "preview"
	q.ID = ""
	busy := send("POST", storageFolders+"/previews", `{"scope":"runs","action":"temporary"}`,
		`{"error":"busy"}`)
	busy.status = 409
	expect(t, run(t, q, busy), "prefStorageBusy")

	q.Action = "cleanup"
	q.ID = storageTestID
	code := strings.Repeat("a", 64)
	q.Input = map[string]string{"ids": "[1]", "confirmation": code, "acceptLoss": "yes"}
	body := `{"previewId":"` + q.ID + `","action":"temporary","ids":[1],"confirmation":"` + code +
		`","acceptLoss":true}`
	rejected := send("POST", storageFolders+"/cleanups", body, `{"error":"stale-preview"}`)
	rejected.status = 409
	expect(t, run(t, q, rejected), "prefStoragePreviewLost")
	rejected.response = `{"error":"changed"}`
	expect(t, run(t, q, rejected), "prefStorageChanged")
}

// Срок уходит в расчёт до отбора папок. Даже при совпадении идентификатора
// ответ с другим сроком не даёт перейти к плану или принять итог удаления.
func TestStorageManualAge(t *testing.T) {
	q := Query{Kind: "action", Resource: "storage", Action: "preview", Target: "completed"}
	expect(t, run(t, q), "invalid")
	for _, invalid := range []string{"", "0", "00", "-1", "1.5", "3651", " 7"} {
		q.Input = map[string]string{"days": invalid}
		expect(t, run(t, q), "invalid")
	}

	q.Input = map[string]string{"days": "30"}
	for _, category := range []string{"completed", "cache", "temporary", "interrupted"} {
		q.Target = category
		body := `{"scope":"runs","olderThanMs":2592000000,"action":"` + category + `"}`
		if category == "completed" {
			body = `{"scope":"runs","olderThanMs":2592000000,"action":"remove"}`
		}
		if category == "interrupted" {
			body = `{"scope":"runs","olderThanMs":2592000000,"interrupted":true,"action":"remove"}`
		}
		expect(t, run(t, q, send("POST", storageFolders+"/previews", body, acceptedStorage)), "")
	}

	q.Target = "completed"
	q.ID = storageTestID
	q.Action = "poll"
	q.Step = "preview"
	url := storagePath + "/operations/" + q.ID
	page := `{"operation":{"id":"` + q.ID + `","kind":"preview","status":"done","scope":"runs",
		"olderThanMs":2592000000,"action":"remove"}}`
	expect(t, run(t, q, get(url, strings.Replace(page, "2592000000", "0", 1))), "invalid")
	expect(t, run(t, q, get(url, strings.Replace(page, "remove", "temporary", 1))), "invalid")
	body := `{"previewId":"` + q.ID + `","category":"completed"}`
	empty := `{"previewId":"` + q.ID + `","action":"remove","ids":[]}`
	expect(t, run(t, q, get(url, page), send("POST", storageFolders+"/plan", body, empty)), "")

	q.Step = "cleanup"
	page = strings.Replace(page, `"preview"`, `"cleanup"`, 1)
	expect(t, run(t, q, get(url, page)), "")
	q.Input["days"] = "31"
	expect(t, run(t, q, get(url, page)), "invalid")
}

// Расчёт прерванных передаёт серверу отдельный явный признак. До согласия
// нельзя вызвать удаление, подменить код или номер строки снимка.
func TestStorageOperations(t *testing.T) {
	q := Query{Kind: "action", Resource: "storage", Action: "inventory"}
	start := send("POST", storagePath+"/inventory", "{}", acceptedStorage)
	expect(t, run(t, q, start), "")
	q.Action = "preview"
	q.Target = "interrupted"
	open := send("POST", storageFolders+"/previews", `{"scope":"runs","interrupted":true,"action":"remove"}`,
		acceptedStorage)
	reply := run(t, q, open)
	expect(t, reply, "")
	q.ID = reply.Operation
	q.Action = "poll"
	q.Step = "preview"
	url := storagePath + "/operations/" + storageTestID
	page := `{"operation":{"id":"` + storageTestID + `","kind":"preview","status":"done","scope":"runs",
		"action":"remove","interrupted":true,"olderThanMs":3600000,"current":"HIDDEN"},"rows":[{"path":"HIDDEN"}]}`
	expect(t, run(t, q, get(url, strings.Replace(page, "done", "working", 1))), "")
	expect(t, run(t, q, get(url, strings.Replace(page, "true", "false", 1))), "invalid")
	expect(t, run(t, q, get(url, strings.Replace(page, "3600000", "0", 1))), "invalid")

	code := strings.Repeat("a", 64)
	header := `{"previewId":"` + storageTestID + `"`
	selection := header + `,"action":"remove","ids":[3,7],"confirmation":"` + code + `"`
	body := header + `,"category":"interrupted"}`
	answer := selection + `,"files":9,"reclaimable":123}`
	plan := send("POST", storageFolders+"/plan", body, answer)
	reply = run(t, q, get(url, page), plan)
	expect(t, reply, "")
	if reply.Values["bytes"] != int64(123) || reply.Values["count"] != 2 {
		t.Fatal(reply)
	}

	q.Action = "cleanup"
	q.Input = map[string]string{
		"ids":          reply.Values["ids"].(string),
		"confirmation": reply.Values["confirmation"].(string),
	}
	expect(t, run(t, q), "invalid")
	q.Input["acceptLoss"] = "yes"
	accept := send("POST", storageFolders+"/cleanups", selection+`,"acceptLoss":true}`, acceptedStorage)
	expect(t, run(t, q, accept), "")
	accept.response = "{}"
	if !run(t, q, accept).Unknown {
		t.Fatal("Потерянный ответ не должен разрешать автоматический повтор")
	}

	for _, ids := range []string{"[]", "[-1]", "[3,3]", "[1.1]"} {
		q.Input["ids"] = ids
		expect(t, run(t, q), "invalid")
	}
	q.Action = "release"
	expect(t, run(t, q, send("POST", storageFolders+"/release", header+"}", `{"released":true}`)), "")
}
