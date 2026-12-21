//go:build linux && !android

package settings

import "testing"

// Диалог отфильтровывает сохранённые секреты и соблюдает условие способа входа.
// Проверка не обновляет выбор досок и не включает ранее выключенного драйвера.
func TestTrackerSetup(t *testing.T) {
	const list = `{"revision":7,"drivers":[{"id":"sample","configured":true,"schema":{
		"host":{"type":"string","label":{"key":"core.trackerPortal"},"required":true},
		"method":{"type":"select","options":[{"value":"key"},{"value":"user"}]},
		"token":{"type":"string","secret":true,"visibleIf":{"field":"method","equals":"key"}},
		"password":{"type":"string","secret":true,"visibleIf":{"field":"method","equals":"user"}}
	}}]}`
	const current = `{"drivers":["other"],"default":"other","revision":7,
		"settings":{"sample":{"host":"https://example.org","token":"HIDDEN","method":"user"},
		"other":{"host":"HIDDEN"}}}`
	const path = "/api/trackers"
	catalog := get(path, list)
	values := get(path+"/settings", current)
	q := Query{Kind: "action", Resource: "tracker", ID: "sample", Action: "form"}
	initial := run(t, q, catalog, values)
	expect(t, initial, "")
	form := initial.Info.(*trackerForm)
	if len(form.Fields) != 4 || form.Fields[0].Key != "host" || form.Fields[1].Key != "method" {
		t.Fatal(form.Fields)
	}

	q.Action = "test"
	q.Revision = form.Revision
	q.Input = map[string]string{
		"host": "example.org", "method": "key", "token": "demo", "password": "HIDDEN", "ignored": "HIDDEN",
	}
	const data = `{"host":"https://example.org","method":"key","token":"demo"}`
	const testBody = `{"driverId":"sample","expectedRevision":7,"settings":` + data + `}`
	test := send("POST", path+"/test-connection", testBody, `{"ok":true}`)
	expect(t, run(t, q, catalog, values, test), "")
	test.response = `{"ok":false,"error":"HIDDEN"}`
	expect(t, run(t, q, catalog, values, test), "prefTrackerFailed")
	q.Action = "save"
	const saveBody = `{"drivers":["other"],"default":"other","expectedRevision":7,
		"settings":{"sample":` + data + `}}`
	expect(t, run(t, q, catalog, values, send("POST", path+"/settings", saveBody, `{"revision":8}`)), "")
	q.Revision = 6
	expect(t, run(t, q, catalog, values), "settingsConflict")
	q.Revision = 7
	q.Input["method"] = "unexpected"
	expect(t, run(t, q, catalog, values), "prefTrackerFields")
}
