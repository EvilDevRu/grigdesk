//go:build linux && !android

package settings

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"

	"grigdesk.local/tools/client/core/internal/testserver"
)

type request struct {
	method   string
	path     string
	body     string
	response string
	status   int
}

// Каждый запрос попадает на одноразовый стенд с ключом теста. Проверяем
// порядок, адреса и всё тело, чтобы случайные данные профиля не ушли в сеть.
func run(t *testing.T, q Query, calls ...request) Reply {
	t.Helper()
	var count atomic.Int32
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		i := int(count.Add(1)) - 1
		if i >= len(calls) {
			t.Errorf("Лишний запрос %s %s", r.Method, r.URL)
			w.WriteHeader(400)
			return
		}
		want := calls[i]
		if want.method != r.Method || want.path != r.URL.RequestURI() {
			t.Errorf("Запрос %d: %s %s, ожидался %s %s", i, r.Method, r.URL, want.method, want.path)
		}
		raw, err := io.ReadAll(r.Body)
		if err != nil {
			t.Error(err)
		}
		checkBody(t, raw, want.body)
		if want.status != 0 {
			w.WriteHeader(want.status)
		}
		fmt.Fprint(w, want.response)
	})
	result := Handle(t.Context(), port, q)
	if got := int(count.Load()); got != len(calls) {
		t.Errorf("Выполнено %d из %d запросов, ошибка %q", got, len(calls), result.Error)
	}
	return result
}

// Разовый номер операции генерируется клиентом. Его формат проверяется
// прямо на приёме, для сравнения остальных полей заменяем его маркером.
func checkBody(t *testing.T, raw []byte, body string) {
	t.Helper()
	if len(raw) == 0 && body == "" {
		return
	}
	var actual, want fields
	if json.Unmarshal(raw, &actual) != nil || json.Unmarshal([]byte(body), &want) != nil {
		t.Errorf("Неожиданное тело запроса %q, ожидалось %q", raw, body)
		return
	}

	if want["operationId"] == "*" && pattern("^[0-9a-f]{32}$")(actual["operationId"]) {
		actual["operationId"] = "*"
	}
	if !reflect.DeepEqual(actual, want) {
		t.Errorf("Получено %v, ожидалось %v", actual, want)
	}
}

func get(path, response string) request {
	return request{method: "GET", path: path, response: response}
}

func send(method, path, body, response string) request {
	return request{method: method, path: path, body: body, response: response}
}

// Проверяем весь сериализованный ответ, включая структурные поля карточек.
// Окну нельзя передавать секреты, ссылки с паролем и текст произвольных ошибок.
func expect(t *testing.T, result Reply, reason string) {
	t.Helper()
	data, err := json.Marshal(result)
	if err != nil || strings.Contains(string(data), "HIDDEN") || result.Error != reason {
		t.Fatalf("Ожидалась ошибка %q, ответ %s (%v)", reason, data, err)
	}
}

// Только явный отказ пакетного сервера отключает проверку версии.
// От старых серверов получаем прежний ответ без признака возможности.
func TestPackageVersionCheck(t *testing.T) {
	for _, tc := range []struct {
		capability string
		installer  bool
	}{
		{`{"kind":"package","canCheck":false,"message":"HIDDEN"}`, true},
		{`{"kind":"package","canCheck":true}`, false},
		{`{"kind":"package"}`, false},
		{`{"kind":"source","canCheck":false}`, false},
		{"null", false},
	} {
		raw := `{"running":{"productVersion":"0.3.0"},"installerOnly":true,"updateCapability":` +
			tc.capability + "}"
		q := Query{Kind: "read", Resource: "version"}
		reply := run(t, q, get("/api/system/version", raw))
		expect(t, reply, "")

		data, err := json.Marshal(reply.Info)
		if err != nil || strings.Contains(string(data), `"installerOnly":true`) != tc.installer {
			t.Errorf("Для %s получено %s (%v)", tc.capability, data, err)
		}
	}
}

// Контракт диктовки возвращает только состояние и выбранную модель.
// Неверный путь или неизвестная операция отбрасываются до сетевого запроса.
func TestSpeechInstaller(t *testing.T) {
	const pending = `{"installed":false,"managed":true,"job":{"stage":"model","status":"running",` +
		`"operation":"install","output":"HIDDEN","error":"HIDDEN"}}`
	q := Query{Kind: "read", Resource: "speechInstallation"}
	state := run(t, q, get(speechInstallPath, pending))
	expect(t, state, "")
	if state.Info.(fields)["status"] != "running" {
		t.Fatalf("Потерян статус установки: %v", state.Info)
	}
	expect(t, run(t, q, get(speechInstallPath, `{"managed":true,"installed":false}`)), "invalid")

	q.Kind = "action"
	q.Action = "install"
	q.Target = "small"
	expect(t, run(t, q, send("POST", speechInstallPath+"/install", `{"modelId":"small"}`, pending)), "")
	q.Target = "../other"
	expect(t, run(t, q), "invalid")
	q.Action = "other"
	expect(t, run(t, q), "invalid")
	q.Action = "uninstall"
	q.Target = ""
	expect(t, run(t, q, send("POST", speechInstallPath+"/uninstall", "{}",
		`{"installed":false,"managed":true,"job":null}`)), "")
}

// Поддерживаем старый сервер с пресетами и новый с выбранной моделью.
// Служебные поля ответа в окно не попадают.
func TestSpeechBackend(t *testing.T) {
	legacy := speech([]byte(`{"settings":{"quality":"fast"}}`))
	expect(t, legacy, "")
	if legacy.Info.(fields)["selected"] != "small" {
		t.Fatal(legacy.Info)
	}
	win := speech([]byte(`{"settings":{"model":"large-v3"},"capabilities":{"dictationBackend":"windows-whisper",` +
		`"dictationModel":"large-v3","cuda":{"state":"HIDDEN"},"local":{"ready":true}}}`))
	expect(t, win, "")
	info := win.Info.(fields)
	if info["selected"] != "large-v3" || info["windows"] != true || info["ready"] != true {
		t.Fatal(info)
	}
}

// Параллельное изменение незатронутого поля арбитра должно сохраниться.
// Модель с разделителем внутри имени возвращается серверу целиком.
func TestPreferences(t *testing.T) {
	const path = "/api/settings/prefs"
	const snapshot = `{"chatAutoContinue":true,"other":"HIDDEN",
		"arbiter":{"modelRef":{"provider":"agent","model":"a/b"},"effort":"high","auto":false}}`
	const updated = `{"arbiter":{"auto":true,"effort":"high","modelRef":{"model":"a/b","provider":"agent"}}}`
	q := Query{Kind: "read", Resource: "prefs"}
	result := run(t, q, get(path, snapshot))
	expect(t, result, "")
	if len(result.Values) != 4 || result.Values["arbiterModel"] != "agent/a/b" {
		t.Fatal(result.Values)
	}

	q.Kind = "write"
	q.Before = fields{"arbiterAuto": false, "arbiterEffort": "low"}
	q.Patch = fields{"arbiterAuto": true}
	expect(t, run(t, q, get(path, snapshot), send("POST", path, updated, updated)), "")
	expect(t, run(t, q, get(path, updated)), "")

	q.Patch = fields{"arbiterEffort": "medium"}
	expect(t, run(t, q, get(path, snapshot)), "settingsConflict")
	const partial = `{"chatAutoContinue":false,"arbiter":{"effort":"low"}}`
	expect(t, run(t, q, get(path, partial)), "settingsConflict")
}

// Изменение одной скорости сохраняет автоматизацию, усилие и точную пару.
// Неверное значение не должно уходить на сервер даже при прямом вызове моста.
func TestArbiterSpeed(t *testing.T) {
	const path = "/api/settings/prefs"
	const before = `{"arbiter":{"auto":true,"autoApply":true,"autoGates":false,
		"modelRef":{"provider":"agent","model":"a/b"},"effort":"max","speed":"fast"}}`
	const after = `{"arbiter":{"auto":true,"autoApply":true,"autoGates":false,
		"modelRef":{"provider":"agent","model":"a/b"},"effort":"max","speed":"ultrafast"}}`
	q := Query{Kind: "read", Resource: "prefs"}
	page := run(t, q, get(path, before))
	expect(t, page, "")
	if page.Values["arbiterSpeed"] != "fast" || page.Values["arbiterModel"] != "agent/a/b" {
		t.Fatal(page.Values)
	}

	q.Kind, q.Before = "write", page.Values
	q.Patch = fields{"arbiterSpeed": "ultrafast"}
	expect(t, run(t, q, get(path, before), send("POST", path, after, after)), "")
	q.Patch = fields{"arbiterSpeed": ""}
	expect(t, run(t, q, get(path, after)), "settingsConflict")
	q.Patch = fields{"arbiterSpeed": "standard", "arbiterModel": "agent/a/b"}
	other := strings.Replace(before, "a/b", "other", 1)
	expect(t, run(t, q, get(path, other)), "settingsConflict")
	q.Patch = fields{"arbiterSpeed": "unsupported"}
	expect(t, run(t, q), "invalid")
}

// Разрешения не подменяют друг друга. Отдельная запись автовозврата
// сохраняет и выбранную модель, и обновлённое из другого окна решение о воротах.
func TestArbiterAutomation(t *testing.T) {
	const path = "/api/settings/prefs"
	const before = `{"arbiter":{"auto":true,"autoApply":false,"autoGates":true,
		"modelRef":{"provider":"agent","model":"a/b"},"effort":"high"}}`
	const after = `{"arbiter":{"auto":true,"autoApply":true,"autoGates":true,
		"modelRef":{"provider":"agent","model":"a/b"},"effort":"high"}}`
	q := Query{Kind: "read", Resource: "prefs"}
	result := run(t, q, get(path, before))
	expect(t, result, "")
	if result.Values["arbiterAutoApply"] != false || result.Values["arbiterAutoGates"] != true {
		t.Fatal(result.Values)
	}

	q.Kind = "write"
	q.Before = fields{"arbiterAutoApply": false, "arbiterAutoGates": false}
	q.Patch = fields{"arbiterAutoApply": true}
	expect(t, run(t, q, get(path, before), send("POST", path, after, after)), "")

	const gatesOnly = `{"arbiter":{"auto":false,"autoApply":false,"autoGates":true,
		"modelRef":{"provider":"agent","model":"a/b"},"effort":"high"}}`
	q.Before = fields{"arbiterAuto": true}
	q.Patch = fields{"arbiterAuto": false}
	expect(t, run(t, q, get(path, before), send("POST", path, gatesOnly, gatesOnly)), "")
}

// Автопубликация требует отдельного переключения. Если новое поле отсутствует,
// старому серверу не уходит мнимое согласие и на экране нечего включать.
func TestArbiterPublication(t *testing.T) {
	const path = "/api/settings/prefs"
	const before = `{"arbiter":{"auto":false,"autoGates":true,"autoPublish":false,"effort":"","modelRef":null}}`
	const after = `{"arbiter":{"auto":false,"autoGates":true,"autoPublish":true,"effort":"","modelRef":null}}`
	q := Query{Kind: "read", Resource: "prefs"}
	result := run(t, q, get(path, before))
	expect(t, result, "")
	if result.Values["arbiterAutoPublish"] != false {
		t.Fatal(result.Values)
	}
	q.Kind, q.Before = "write", result.Values
	q.Patch = fields{"arbiterAutoPublish": true}
	expect(t, run(t, q, get(path, before), send("POST", path, after, after)), "")
	q.Patch = fields{"arbiterAutoPublish": "true"}
	expect(t, run(t, q), "invalid")
	partial := preferencesPatch(result.Values, fields{"arbiterAuto": true})
	if _, sent := partial["arbiter"].(fields)["autoPublish"]; sent {
		t.Fatal("При сохранении разбора отправлено согласие на публикацию")
	}
}

// Успех требует совпадения результата с вводом. Неоднозначный ответ
// не даёт разрешения на повторный POST без новой сверки с источником.
func TestUnknownSave(t *testing.T) {
	const path = "/api/settings/prefs"
	const before = `{"showAllModels":false}`
	const after = `{"showAllModels":true}`
	q := Query{
		Kind: "write", Resource: "prefs",
		Patch: fields{"showAllModels": true}, Before: fields{"showAllModels": false},
	}
	expect(t, run(t, q, get(path, before), send("POST", path, after, before)), "settingsNotSaved")
	result := run(t, q, get(path, before), send("POST", path, after, "{"))
	expect(t, result, "invalid")
	if !result.Unknown || len(result.Values) != 0 {
		t.Fatal("Потерянный ответ должен оставить запись неподтверждённой и не подставлять значения")
	}
	expect(t, run(t, q, get(path, after)), "")

	q.Kind = "read"
	bad := get(path, "")
	bad.status = 503
	result = run(t, q, bad)
	if result.Error == "" || len(result.Values) != 0 {
		t.Fatalf("Сетевая ошибка вернула значения: %+v", result)
	}
}

// У разных ресурсов разные формы записи. Поле по умолчанию в речи
// обнуляется, VPN получает полную конфигурацию, журнал — команду очистки.
func TestResources(t *testing.T) {
	const speechPath = "/api/settings/speech"
	const loggingPath = "/api/settings/factory-debug"
	const vpnPath = "/api/system/vpn-gate"
	const launchPath = "/api/system/launcher"
	q := Query{Kind: "write", Resource: "speech", Patch: fields{"model": ""}, Before: fields{"model": "medium"}}
	expect(t, run(t, q,
		get(speechPath, `{"settings":{"model":"medium","credential":"HIDDEN"}}`),
		send("POST", speechPath, `{"model":null}`, `{"settings":{"model":null,"dictionary":""}}`)), "")

	q.Resource = "logging"
	q.Patch, q.Before = fields{"level": "inherit"}, fields{"level": "errors"}
	expect(t, run(t, q,
		get(loggingPath, `{"configured":"errors","effective":"errors"}`),
		send("POST", loggingPath, `{"clear":true}`, `{"configured":"inherit","effective":"off"}`)), "")

	q.Resource = "vpn"
	q.Patch, q.Before = fields{"iface": "tun1"}, fields{"iface": "tun0"}
	const changed = `{"requireVpn":true,"iface":"tun1","probe":"example.org"}`
	expect(t, run(t, q,
		get(vpnPath, `{"requireVpn":true,"iface":"tun0","probe":"example.org","extra":"HIDDEN"}`),
		send("PUT", vpnPath, changed, changed)), "")

	q.Resource = "autostart"
	q.Patch, q.Before = fields{"enabled": true}, fields{"enabled": false}
	expect(t, run(t, q,
		get(launchPath, `{"autostart":{"unit":"disabled","mode":"user"}}`),
		send("PUT", launchPath+"/autostart", `{"enabled":true}`, `{"autostart":{"unit":"enabled"}}`)), "")
}

// Маршруты и поля выбираются клиентом из закрытого списка. Неподдерживаемые
// команды и идентификаторы отвергаются до обращения к машине.
func TestInvalidQueries(t *testing.T) {
	queries := []Query{
		{Kind: "read", Resource: "/api/settings/prefs"},
		{Kind: "write", Resource: "prefs", Patch: fields{"providerSettings": true}},
		{Kind: "write", Resource: "speech", Patch: fields{"vadSilenceMs": 12.5}},
		{Kind: "write", Resource: "access", Patch: fields{"name": "new"}},
		{Kind: "read", Resource: "access", ID: "../another"},
		{Kind: "action", Resource: "access", ID: "sample", Action: "delete", Target: "a/b"},
		{Kind: "action", Resource: "installation", ID: "sample", Action: "start", Target: "install"},
		{Kind: "action", Resource: "version", Action: "update"},
		{Kind: "action", Resource: "devices", Action: "pair", Input: map[string]string{"name": " "}},
	}
	for _, query := range queries {
		expect(t, run(t, query), "invalid")
	}
}

// Выключение меняет только флаг. Модель передаётся парой вместе с выбранными
// параметрами, даже если в её коде есть разделители или JSON.
func TestChatTitleSettings(t *testing.T) {
	const path = "/api/settings/prefs"
	const snapshot = `{"chatTitle":{"enabled":true,"modelRef":null,"effort":"","speed":""}}`
	const chosen = `{"chatTitle":{"enabled":true,"modelRef":{"provider":"agent","model":"a/b"},
		"effort":"medium","speed":"fast"}}`
	const update = `{"chatTitle":{"modelRef":{"provider":"agent","model":"a/b"},
		"effort":"medium","speed":"fast"}}`
	const disabled = `{"chatTitle":{"enabled":false,"modelRef":{"provider":"agent","model":"a/b"},
		"effort":"medium","speed":"fast"}}`
	q := Query{Kind: "read", Resource: "prefs"}
	before := run(t, q, get(path, snapshot))
	expect(t, before, "")
	if len(before.Values) != 4 || before.Values["chatTitleEnabled"] != true {
		t.Fatal(before.Values)
	}

	q.Kind = "write"
	q.Before = before.Values
	q.Patch = fields{"chatTitleModel": "agent/a/b", "chatTitleEffort": "medium", "chatTitleSpeed": "fast"}
	result := run(t, q, get(path, snapshot), send("POST", path, update, chosen))
	expect(t, result, "")
	if result.Values["chatTitleModel"] != "agent/a/b" {
		t.Fatal(result.Values)
	}

	q.Patch = fields{"chatTitleEnabled": false}
	result = run(t, q, get(path, chosen), send("POST", path, `{"chatTitle":{"enabled":false}}`, disabled))
	expect(t, result, "")
	if result.Values["chatTitleSpeed"] != "fast" || result.Values["chatTitleEnabled"] != false {
		t.Fatal(result.Values)
	}

	q.Patch = fields{"chatTitleSpeed": "unsupported"}
	expect(t, run(t, q), "invalid")
}
