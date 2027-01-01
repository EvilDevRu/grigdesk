//go:build linux && !android

package settings

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"grigdesk.local/tools/client/core/internal/testserver"
)

// Неопубликованные значения остаются только внутри Go. Меняем один ключ
// из декларации, не теряя остальные значения при полной замене схемы.
func TestPluginForm(t *testing.T) {
	const list = `{"plugins":[{"id":"sample","enabled":false,
		"settings":[{"key":"weight","type":"number","min":1,"max":5,"step":2},
		{"key":"unseen","type":"secret"},{"key":"custom","type":"model"},
		{"key":"credential","type":"string","secret":true}],
		"placements":[{"slot":"task.head","enabled":false,"label":"Task"}],
		"values":{"weight":1,"unseen":"HIDDEN","custom":null,"credential":"HIDDEN","injected":"HIDDEN"}}]}`
	const path = "/api/plugins"
	const endpoint = path + "/sample/settings"
	const key = "sample/field/weight"
	const slot = "sample/slot/task.head"
	q := Query{Kind: "read", Resource: "plugins"}
	initial := run(t, q, get(path, list))
	expect(t, initial, "")
	if len(initial.Values) != 4 || initial.Values[key] != float64(1) || initial.Values[slot] != false {
		t.Fatal(initial.Values)
	}
	q.Kind, q.ID = "write", "sample"
	q.Before = initial.Values
	q.Patch = fields{key: float64(3), slot: true}
	const payload = `{"placements":{"task.head":true},
		"values":{"unseen":"HIDDEN","custom":null,"credential":"HIDDEN","weight":3}}`
	const ack = `{"ok":true,"values":{"weight":3,"unseen":"HIDDEN","custom":null},
		"placements":[{"slot":"task.head","enabled":true}]}`
	result := run(t, q, get(path, list), send("PUT", endpoint, payload, ack))
	expect(t, result, "")
	if len(result.Values) != 2 || result.Values[slot] != true {
		t.Fatal(result.Values)
	}
	result = run(t, q, get(path, list), send("PUT", endpoint, payload, `{"ok":true,"values":{"weight":3}}`))
	expect(t, result, "settingsNotSaved")
	if len(result.Values) != 1 || result.Values[key] != float64(3) {
		t.Fatal("Потеряно частичное подтверждение")
	}

	q.Patch = fields{key: float64(2)}
	expect(t, run(t, q, get(path, list)), "invalid")
	q.Patch = fields{"sample/enabled": true}
	const toggle = `{"ok":true,"enabled":true,"needsRestart":true}`
	result = run(t, q, get(path, list), send("POST", path+"/sample/toggle", `{"enabled":true}`, toggle))
	expect(t, result, "")
	if result.Info.(fields)["restart"] != true {
		t.Fatal("Сервер ожидает перезапуска")
	}
}

// Старые поля плагинов принимают прежнюю пару с усилием. Для нового
// поля разрешены только известные скорости, отдельно или с усилием.
func TestPluginModelSpeed(t *testing.T) {
	legacy := option{Type: "model"}
	current := option{Type: "model", SupportsSpeed: true}
	ref := map[string]any{"provider": "agent", "model": "a/b"}
	for _, effort := range []string{"", "high"} {
		if effort != "" {
			ref["effort"] = effort
		}
		if !legacy.accepts(ref) || !current.accepts(ref) {
			t.Fatal(ref)
		}
		for _, speed := range []any{"standard", "fast", "ultrafast", "", nil, "unsupported", 1} {
			ref["speed"] = speed
			valid := speed == "standard" || speed == "fast" || speed == "ultrafast"
			if legacy.accepts(ref) || current.accepts(ref) != valid {
				t.Fatal(ref)
			}
		}
		delete(ref, "speed")
	}
	ref["extra"] = true
	if current.accepts(ref) || !current.accepts(nil) {
		t.Fatal(ref)
	}
}

// Подтверждение даётся конкретному тексту и направлению действия.
// При смене предупреждения окно не вправе молча сохранить переключатель.
func TestProviderControl(t *testing.T) {
	const path = "/api/providers"
	const list = `{"providers":[{"id":"agent","available":false,"version":null,
		"accessProfiles":{"supported":true,"token":"HIDDEN"},"settings":[
		{"id":"mode","label":"Allow","kind":"toggle","value":false,"confirm":{"on":{"text":"Confirm"}}},
		{"id":"nativeSettings","value":{"hidden":"HIDDEN"}},
		{"id":"path","kind":"text","value":"HIDDEN"}]}]}`
	q := Query{Kind: "read", Resource: "providers", Action: "refresh"}
	initial := run(t, q, get(path+"?refresh=1", list))
	expect(t, initial, "")
	cards := initial.Items.([]provider)
	if len(cards) != 1 || !cards[0].AccessProfiles.Supported || len(cards[0].Settings) != 1 ||
		cards[0].Settings[0].ConfirmOn != "Confirm" || initial.Values["agent/mode"] != false {
		t.Fatal(cards)
	}

	q.Kind, q.ID, q.Action = "write", "agent", ""
	q.Patch, q.Before = fields{"agent/mode": true}, initial.Values
	expect(t, run(t, q, get(path, list)), "settingsConflict")
	q.Input = map[string]string{"confirm": "Confirm"}
	const payload = `{"settingId":"mode","value":true,"confirmed":true}`
	const ack = `{"ok":true,"settings":[{"id":"mode","kind":"toggle","value":true}]}`
	expect(t, run(t, q, get(path, list), send("POST", path+"/agent/settings", payload, ack)), "")
}

// Версию общей поставки показывает только установленная карточка. После
// удаления старое значение из привязки не подтверждает наличие программы.
func TestDistributionVersions(t *testing.T) {
	const list = `{"providers":[
		{"id":"one","version":"0.2.3-alpha.2","installed":true,"distribution":{"installedVersion":"0.2.7-rc.3"}},
		{"id":"two","installed":false,"distribution":{"installedVersion":"0.2.6"}},
		{"id":"cli","installed":true,"version":"2.1.1"}]}`
	q := Query{Kind: "read", Resource: "providers"}
	for _, action := range []string{"", "check", "sync", "refresh"} {
		q.Action = action
		if Timeout(q) != 5*time.Minute {
			t.Fatal("Слишком короткий срок загрузки каталога", action)
		}
	}

	reply := run(t, q, get("/api/providers?refresh=1", list))
	expect(t, reply, "")
	cards := reply.Items.([]provider)
	if len(cards) != 3 || cards[0].Version != "0.2.7-rc.3" || cards[1].Version != "" ||
		cards[2].Version != "2.1.1" {
		t.Fatal(cards)
	}
}

// Только для внешней управляемой поставки с новой версией и планом v2
// действие установки может представлять обновление в настройках.
func TestExternalDistributionUpdate(t *testing.T) {
	const list = `{"providers":[
		{"id":"one","name":"One","installed":true,"updateAvailable":true,"latest":"0.2.8",
		 "distribution":{"managed":true,"external":true,"installedVersion":"0.2.5","installGroup":"one-set"},
		 "installation":{"canInstall":true,"lifecycleProtocol":2}},
		{"id":"two","name":"Two","installed":true,
		 "distribution":{"managed":true,"external":true,"installedVersion":"0.2.8","installGroup":"one-set"},
		 "installation":{"canInstall":true,"lifecycleProtocol":2}},
		{"id":"other","installed":true,"updateAvailable":true,"latest":"0.2.8",
		 "distribution":{"managed":true,"external":true,"installedVersion":"0.2.5","installGroup":"other"},
		 "installation":{"canInstall":true}},
		{"id":"cli","installed":true,"updateAvailable":true,"latest":"2.1.1",
		 "installation":{"canInstall":true,"lifecycleProtocol":2}}]}`
	q := Query{Kind: "read", Resource: "providers"}
	reply := run(t, q, get("/api/providers?wait=1", list))
	expect(t, reply, "")
	cards := reply.Items.([]provider)

	if len(cards) != 4 || !cards[0].UpdateViaInstall || cards[0].Installation.Update {
		t.Fatal(cards)
	}
	for i, card := range cards {
		if i > 0 && card.UpdateViaInstall {
			t.Fatal(card)
		}
		group := card.SharedProviders
		if i < 2 && (len(group) != 2 || group[0].ID != "one" || group[1].Name != "Two") ||
			i >= 2 && len(group) != 0 {
			t.Fatal(card)
		}
	}
}

// Файл из выбранного npm-пакета есть, но проверка запуска не удалась.
// В клиенте остаются номер пакета и обслуживание, доступ к чату закрыт.
func TestPackageProbeFailure(t *testing.T) {
	const list = `{"providers":[{"id":"cli","version":"1.2.3","probeFailed":true,
		"available":false,"installed":false,"installation":{"canReinstall":true,"canUninstall":true}}]}`
	q := Query{Kind: "read", Resource: "providers"}
	reply := run(t, q, get("/api/providers?wait=1", list))
	expect(t, reply, "")
	card := reply.Items.([]provider)[0]
	if !card.ProbeFailed || card.Installed || card.Available || card.Version != "1.2.3" {
		t.Fatal(card)
	}
}

// Ручная проверка не запускает установку и не вызывает принудительный опрос моделей.
// Версии и разрешённые действия читаем из актуальной карточки после ответа реестра.
func TestCheckProviderVersions(t *testing.T) {
	const path = "/api/providers/check-updates"
	const list = `{"providers":[{"id":"agent","version":"1.0","latest":"2.0",
		"updateAvailable":true,"installation":{"canUpdate":true,"updateCommand":"HIDDEN"}}]}`
	q := Query{
		Kind:     "read",
		Resource: "providers",
	}
	expect(t, run(t, q, get("/api/providers?wait=1", list)), "")
	q.Action = "sync"
	expect(t, run(t, q, get("/api/providers?wait=1", list)), "")
	q.Action = "check"
	check := send("POST", path, "{}", `{"updates":[]}`)
	reply := run(t, q, check, get("/api/providers?wait=1", list))
	expect(t, reply, "")
	cards := reply.Items.([]provider)
	if len(cards) != 1 || !cards[0].UpdateAvailable || !cards[0].Installation.Update {
		t.Fatal(cards)
	}

	expect(t, run(t, q, send("POST", path, "{}", `{}`)), "invalid")
}

// Списки досок сохраняются с последней ревизией. Недоступный выбор
// не должен оставлять выключенного драйвера источником задач по умолчанию.
func TestTrackers(t *testing.T) {
	const path = "/api/trackers"
	const list = `{"drivers":[{"id":"a"},{"id":"b"}],"enabledIds":["a"],"default":"a","revision":2}`
	q := Query{
		Kind: "write", Resource: "trackers", Patch: fields{"driver/a": false},
		Before: fields{"driver/a": true, "driver/b": false, "default": "a"},
	}
	expect(t, run(t, q, get(path, list)), "settingsChooseDriver")
	q.Patch = fields{"driver/b": true, "default": "b"}
	const body = `{"expectedRevision":2,"drivers":["a","b"],"default":"b"}`
	const ack = `{"revision":3,"drivers":["a","b"],"default":"b"}`
	expect(t, run(t, q, get(path, list), send("POST", path+"/settings", body, ack)), "")
}

// Первая доска без настроек ещё не загружена на сервере. Выбор основной
// доски уходит вместе с включением, снятие последней отправляет пустой список и null.
func TestFirstBoard(t *testing.T) {
	const path = "/api/trackers"
	const before = `{"drivers":[{"id":"plain","status":"available","configured":false,"schema":{}}],
		"enabledIds":[],"default":null,"revision":1}`
	const after = `{"drivers":[{"id":"plain","status":"active","configured":true}],
		"enabledIds":["plain"],"default":"plain","revision":2}`
	q := Query{Kind: "read", Resource: "trackers"}
	page := run(t, q, get(path, before))
	expect(t, page, "")
	if rows := page.Items.([]driver); len(rows) != 1 || rows[0].Setup || rows[0].Status != "available" {
		t.Fatal(page.Items)
	}

	q.Kind = "write"
	q.Before = page.Values
	q.Patch = fields{"driver/plain": true}
	expect(t, run(t, q, get(path, before)), "settingsChooseDriver")
	q.Patch["default"] = "plain"
	const enable = `{"expectedRevision":1,"drivers":["plain"],"default":"plain"}`
	const on = `{"revision":2,"drivers":["plain"],"default":"plain"}`
	active := run(t, q, get(path, before), send("POST", path+"/settings", enable, on))
	expect(t, active, "")
	if ids := active.Info.(fields)["enabledIds"].([]string); len(ids) != 1 || ids[0] != "plain" {
		t.Fatal(active.Info)
	}

	q.Before = active.Values
	q.Patch = fields{"driver/plain": false, "default": ""}
	const disable = `{"expectedRevision":2,"drivers":[],"default":null}`
	const off = `{"revision":3,"drivers":[],"default":null}`
	empty := run(t, q, get(path, after), send("POST", path+"/settings", disable, off))
	expect(t, empty, "")
	if empty.Values["default"] != "" || len(empty.Info.(fields)["enabledIds"].([]string)) != 0 {
		t.Fatal(empty)
	}
}

// Включение порта допустимо только на сети из последнего снимка.
// Настроенные вручную адреса не теряются при отправке одиночного адреса.
func TestDirectAccess(t *testing.T) {
	const path = "/api/devices/access"
	const base = `{"networks":[{"host":"192.0.2.1"}],"direct":{"state":"disabled","enabled":false}}`
	const changed = `{"enabled":true,"addresses":[{"host":"192.0.2.1","port":8145}]}`
	const online = `{"networks":[],"direct":{"state":"online","enabled":true,
		"addresses":[{"host":"192.0.2.1","port":8145}]}}`
	q := Query{
		Kind: "write", Resource: "direct",
		Patch: fields{"enabled": true, "host": "192.0.2.2"}, Before: fields{"enabled": false, "host": ""},
	}
	expect(t, run(t, q, get(path, base)), "settingsAddressRequired")
	q.Patch["host"] = "192.0.2.1"
	expect(t, run(t, q, get(path, base), send("PUT", path+"/direct", changed, online)), "")
	const multiple = `{"networks":[],"direct":{"state":"online","addresses":[{},{}]}}`
	expect(t, run(t, q, get(path, multiple)), "settingsConflict")
	expect(t, Handle(t.Context(), -1, q), "settingsLocalOnly")
}

// Список способов и конкретный шаг входа передают ключи перевода.
// Старый текст сохраняется для клиента без нужной строки в словаре.
func TestAccessLabels(t *testing.T) {
	const path = "/api/providers/agent/access-profiles"
	const list = `{"profiles":[],"methods":[{"id":"api","label":"Original","labelKey":"standard",
		"limitationKey":"limit","fields":[{"id":"token","labelKey":"key"}]}]}`
	q := Query{Kind: "read", Resource: "access", ID: "agent"}
	reply := run(t, q, get(path, list))
	expect(t, reply, "")
	m := reply.Info.(*accessList).Methods[0]
	if m.Label != "Original" || m.LabelKey != "standard" || m.LimitationKey != "limit" ||
		m.Fields[0].LabelKey != "key" {
		t.Fatal("Потеряны подписи способа входа")
	}

	const step = `{"id":"try","methodId":"api","state":"pending","step":{"kind":"fields",
		"fields":[{"id":"token","labelKey":"key","value":"HIDDEN"}]}}`
	q.Kind, q.Action, q.Target = "action", "poll", "try"
	reply = run(t, q, get(path+"/attempts/try", step))
	expect(t, reply, "")
	if reply.Info.(attempt).Step.Fields[0].LabelKey != "key" {
		t.Fatal("Потеряна подпись поля на шаге входа")
	}
}

// Вход и восстановление используют публичный номер операции. Секреты
// шага не должны вернуться вместе с подтверждением или ошибкой от сервера.
func TestAccess(t *testing.T) {
	const path = "/api/providers/agent/access-profiles"
	const begin = `{"operationId":"*","methodId":"api","name":"Demo"}`
	const pending = `{"id":"try","methodId":"api","state":"pending","revision":1,
		"step":{"id":"ask","kind":"fields","url":"file:///HIDDEN",
		"fields":[{"id":"key","kind":"secret","value":"HIDDEN"}]}}`
	q := Query{
		Kind: "action", Resource: "access", ID: "agent", Action: "begin",
		Input: map[string]string{"name": " Demo ", "methodId": "api"},
	}
	result := run(t, q, send("POST", path+"/attempts", begin, pending))
	expect(t, result, "")
	if result.Info.(attempt).Step.URL != "" {
		t.Fatal("Ожидалась очистка адреса")
	}

	q.Action, q.Target, q.Step, q.Revision = "submit", "try", "ask", 1
	q.Input = map[string]string{"key": "HIDDEN"}
	const submit = `{"operationId":"*","expectedRevision":1,"input":{"key":"HIDDEN"}}`
	result = run(t, q, send("POST", path+"/attempts/try/steps/ask", submit, "{"))
	expect(t, result, "invalid")
	if !result.Unknown || len(result.Operation) != 32 {
		t.Fatal("Для проверки результата нужен номер операции")
	}
	q.Action, q.Target, q.Input = "resolve", result.Operation, nil
	expect(t, run(t, q,
		get(path+"/operations/"+result.Operation, `{"state":"completed","attemptId":"try"}`),
		get(path+"/attempts/try", pending)), "")

	q.Action, q.Target = "activate", "second"
	stale := send("POST", path+"/second/activate", `{"operationId":"*","expectedRevision":1}`,
		`{"error":"stale_revision","message":"HIDDEN"}`)
	stale.status = 409
	expect(t, run(t, q, stale), "settingsConflict")
}

// Установка может завершиться успешно, хотя терминал или список моделей
// требуют внимания. Произвольные сообщения и журналы в окно не передаются.
func TestInstallationWarnings(t *testing.T) {
	const path = "/api/providers/installations/v2/current"
	const snapshot = `{"recent":{"agent":{"id":"done","providerId":"agent","operation":"update",
		"status":"succeeded","outcome":"updated","outputTail":"HIDDEN",
		"warnings":["HIDDEN",{"code":"models_refresh_failed","message":"HIDDEN"}],
		"terminal":{"status":"needs_setup","binDirectory":"HIDDEN"}}}}`
	q := Query{Kind: "read", Resource: "installation"}
	reply := run(t, q, get(path, snapshot))
	expect(t, reply, "")
	job := reply.Info.(*installStatus).Recent["agent"]
	if !job.Warnings.Models || job.Terminal == nil || job.Terminal.Status != "needs_setup" {
		t.Fatal(job)
	}
}

// Скачивание и проверка зависимостей входят в подготовку даже при первом нажатии.
// Длинный срок не должен затронуть подтверждение, опрос и другие настройки.
func TestInstallationTimeout(t *testing.T) {
	q := Query{Kind: "action", Resource: "installation", Action: "prepare"}
	for _, target := range []string{"install", "update", "reinstall"} {
		q.Target = target
		if got := Timeout(q); got != 12*time.Minute {
			t.Errorf("Подготовка %s получила срок %v", target, got)
		}
	}

	for _, other := range []Query{
		{Kind: "action", Resource: "installation", Target: "install", Action: "start"},
		{Kind: "action", Resource: "installation", Target: "uninstall", Action: "prepare"},
		{Kind: "action", Resource: "packages", Target: "install", Action: "prepare"},
		{Kind: "write", Resource: "providers"},
	} {
		if got := Timeout(other); got != 45*time.Second {
			t.Errorf("Срок изменился для %+v, получено %v", other, got)
		}
	}
	if got := Timeout(Query{Kind: "read", Resource: "installation"}); got != 20*time.Second {
		t.Errorf("Срок опроса установки изменился на %v", got)
	}
}

// Истёкший срок подготовки не создаёт задание. При обрыве запроса запуска
// прежнее правило требует проверить итог на сервере до следующего действия.
func TestInstallationDeadline(t *testing.T) {
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		t.Errorf("После истечения срока ушёл запрос %s", r.URL)
	})
	q := Query{
		Kind:     "action",
		Resource: "installation",
		ID:       "sample",
		Action:   "prepare",
		Target:   "install",
		Protocol: 2,
	}
	ctx, cancel := context.WithDeadline(t.Context(), time.Now().Add(-time.Second))
	defer cancel()

	reply := Handle(ctx, port, q)
	expect(t, reply, "prefAgentPrepareTimeout")
	if reply.Unknown || reply.Info != nil {
		t.Fatal("Потеря плана не означает потерю подтверждения запуска")
	}

	timeout := send("POST", "/api/providers/installations/v2/sample/install/prepare",
		`{}`, `{"error":"npm_command_timeout"}`)
	timeout.status = 409
	expect(t, run(t, q, timeout), "prefAgentPrepareTimeout")

	q.Action = "start"
	q.Input = map[string]string{"token": "sample"}
	reply = Handle(ctx, port, q)
	expect(t, reply, "offline")
	if !reply.Unknown {
		t.Fatal("Состояние прерванного запуска неизвестно")
	}
}

// Подготовка только выдаёт предварительный просмотр. Отдельная команда
// запуска несёт одноразовое подтверждение без команды и путей из UI.
func TestInstallation(t *testing.T) {
	const path = "/api/providers/installations/v2/sample/install"
	q := Query{
		Kind:     "action",
		Resource: "installation",
		ID:       "sample",
		Action:   "prepare",
		Target:   "install",
		Protocol: 2,
	}
	const template = `{"providerId":"sample","operation":"install","expiresAt":%d,"token":"accepted",
		"command":"example","warnings":[],"shellChanges":[],"affectedProviderIds":["sample"],
		"footprint":[],"holders":[]}`
	preview := fmt.Sprintf(template, time.Now().Add(time.Minute).UnixMilli())
	expect(t, run(t, q, send("POST", path+"/prepare", "{}", preview)), "")
	held := strings.Replace(preview, `"holders":[]`, `"holders":[{"id":"HIDDEN"}]`, 1)
	expect(t, run(t, q, send("POST", path+"/prepare", "{}", held)), "prefInstallHeld")
	q.Action = "start"
	q.Input = map[string]string{"token": "accepted"}
	const token = `{"preparationToken":"accepted"}`
	const running = `{"active":{"id":"a","providerId":"sample","operation":"install",
		"status":"running"},"recent":{}}`
	const done = `{"active":null,"recent":{"sample":{"id":"a","providerId":"sample",
		"operation":"install","status":"succeeded","after":"1.0"}}}`
	expect(t, run(t, q, send("POST", path+"/start", token, running)), "")
	expect(t, run(t, q, send("POST", path+"/start", token, done)), "")
	other := strings.Replace(running, "sample", "other", 1)
	reply := run(t, q, send("POST", path+"/start", token, other))
	expect(t, reply, "invalid")
	if !reply.Unknown {
		t.Fatal("Постороннее задание не подтверждает запуск")
	}

	for _, test := range []struct {
		code string
		want string
	}{
		{"busy", "settingsBusy"},
		{"provider_in_use", "prefInstallHeld"},
		{"preparation_invalid", "settingsConflict"},
		{"preparation_changed", "settingsConflict"},
		{"preparation_expired", "settingsConflict"},
		{"preparation_consumed", "settingsConflict"},
		{"recovery_not_resolved", "prefRecoveryRequired"},
	} {
		t.Run(test.code, func(t *testing.T) {
			failure := send("POST", path+"/start", `{"preparationToken":"accepted"}`,
				fmt.Sprintf(`{"error":%q}`, test.code))
			failure.status = 409
			expect(t, run(t, q, failure), test.want)
		})
	}
}
