//go:build linux && !android

package settings

import (
	"encoding/json"
	"strings"
	"testing"
)

const connectionCatalog = `{"providers":[{"id":"tripo","kind":"api","installed":true,
	"available":false,"credentialConnection":true,"credentials":[
	{"env":"TRIPO_API_KEY","kind":"secret","set":false,"inFile":false,"value":"PRIVATE","preview":"PRIVATE"},
	{"env":"TRIPO_REGION","kind":"choice","value":null,"options":[
	{"value":"ov","label":"International"},{"value":"cn","label":"China"}]}]}]}`

// Встроенный исполнитель остаётся установленным без доступа. Окно получает
// декларацию формы без значения и хвоста ключа даже при неожиданном ответе.
func TestProviderConnectionCatalog(t *testing.T) {
	q := Query{Kind: "read", Resource: "providers"}
	reply := run(t, q, get("/api/providers?wait=1", connectionCatalog))
	expect(t, reply, "")
	card := reply.Items.([]provider)[0]
	raw, err := json.Marshal(card)
	if err != nil || strings.Contains(string(raw), "PRIVATE") || !card.Installed || card.Available ||
		card.Installation != nil || card.Connection == nil || card.Connection.Choice.Value != "ov" {
		t.Fatal("Каталог не возвращает безопасную форму подключения")
	}
}

// Первичная запись, смена региона и удаление используют разные payload.
// Ни произвольное поле, ни удаление внешнего ключа не достигают POST.
func TestProviderConnectionSave(t *testing.T) {
	const list = "/api/providers?wait=1"
	const endpoint = "/api/providers/tripo/credentials"
	const ack = `{"ok":true,"credentials":[{"value":"PRIVATE","preview":"PRIVATE"}]}`
	q := Query{Kind: "action", Resource: "providerCredentials", ID: "tripo", Action: "save"}
	q.Input = map[string]string{"TRIPO_API_KEY": " fictitious-key ", "TRIPO_REGION": "ov"}
	reply := run(t, q, get(list, connectionCatalog), send("POST", endpoint,
		`{"values":{"TRIPO_API_KEY":"fictitious-key","TRIPO_REGION":"ov"}}`, ack))
	expect(t, reply, "")
	payload, _ := json.Marshal(reply)
	if strings.Contains(string(payload), "PRIVATE") || strings.Contains(string(payload), "fictitious") {
		t.Fatal("Подтверждение раскрывает данные доступа")
	}

	q.Input = map[string]string{"TRIPO_REGION": "cn"}
	expect(t, run(t, q, get(list, connectionCatalog)), "prefCredentialInvalid")
	stored := strings.Replace(connectionCatalog, `"set":false,"inFile":false`, `"set":true,"inFile":true`, 1)
	expect(t, run(t, q, get(list, stored),
		send("POST", endpoint, `{"values":{"TRIPO_REGION":"cn"}}`, ack)), "")
	rejected := send("POST", endpoint, `{"values":{"TRIPO_REGION":"cn"}}`,
		`{"error":"credential_option_unknown","message":"PRIVATE"}`)
	rejected.status = 400
	expect(t, run(t, q, get(list, stored), rejected), "prefCredentialInvalid")

	for name, value := range map[string]string{"TRIPO_REGION": "wrong", "UNDECLARED": "ov", "TRIPO_API_KEY": ""} {
		q.Input = map[string]string{name: value}
		expect(t, run(t, q, get(list, stored)), "prefCredentialInvalid")
	}

	q.Action, q.Input = "remove", nil
	expect(t, run(t, q, get(list, stored), send("POST", endpoint,
		`{"values":{"TRIPO_API_KEY":null}}`, ack)), "")
	external := strings.Replace(stored, `"inFile":true`, `"inFile":false`, 1)
	expect(t, run(t, q, get(list, external)), "prefCredentialInvalid")
	expect(t, run(t, q, get(list, connectionCatalog)), "prefCredentialInvalid")
}

// HTTP 409 при подготовке Kimi имеет собственную причину. Истёкший токен
// остаётся отдельным состоянием, а сырая диагностика сервера не видна в Qt.
func TestInstallationErrorCodes(t *testing.T) {
	const endpoint = "/api/providers/installations/v2/kimi/install/prepare"
	q := Query{Kind: "action", Resource: "installation", ID: "kimi", Protocol: 2,
		Target: "install", Action: "prepare"}
	for code, label := range map[string]string{
		"shell_unsupported":             "prefAgentShellUnsupported",
		"android_package_unavailable":   "prefAgentAndroidUnavailable",
		"android_package_signature":     "prefAgentAndroidSignature",
		"android_package_cancelled":     "prefAgentAndroidCancelled",
		"android_package_probe_failed":  "prefAgentAndroidProbe",
		"npm_missing":                   "prefAgentNpmMissing",
		"preparation_changed":           "settingsConflict",
		"installation_conflict":         "prefAgentPathConflict",
		"installer_strategy_unverified": "prefAgentPackageUnverified",
		"state_unavailable":             "prefAgentStateRead",
		"state_write_failed":            "prefAgentStateStorage",
		"future_install_code":           "prefAgentInstallUnavailable",
	} {
		response := send("POST", endpoint, "{}", `{"error":"`+code+`","message":"PRIVATE"}`)
		response.status = 409
		expect(t, run(t, q, response), label)
	}
}

// Актуальная версия — результат проверки обновления до показа команды.
// У другого действия тот же код ответа не должен означать успех.
func TestInstallationAlreadyCurrent(t *testing.T) {
	const endpoint = "/api/providers/installations/v2/deepseek/"
	q := Query{Kind: "action", Resource: "installation", ID: "deepseek", Protocol: 2,
		Target: "update", Action: "prepare"}
	data := `{"error":"distribution_current","message":"HIDDEN"}`
	check := send("POST", endpoint+"update/prepare", "{}", data)
	check.status = 409
	reply := run(t, q, check)
	expect(t, reply, "")
	info, ok := reply.Info.(fields)
	if !ok || len(info) != 1 || info["outcome"] != "current" {
		t.Fatalf("Ожидался результат без команды и подтверждения, получено %v", reply.Info)
	}

	q.Target = "reinstall"
	reinstall := send("POST", endpoint+"reinstall/prepare", "{}", data)
	reinstall.status = 409
	expect(t, run(t, q, reinstall), "prefAgentInstallUnavailable")

	q.Target, q.Action = "update", "start"
	q.Input = map[string]string{"token": "test"}
	start := send("POST", endpoint+"update/start", `{"preparationToken":"test"}`, data)
	start.status = 409
	expect(t, run(t, q, start), "prefAgentInstallUnavailable")
}

// Подсказка об ограничении платформы исходит от подключённого сервера.
// Окну нужны известные признаки, а не произвольное описание ошибки.
func TestAgentLinuxRequirement(t *testing.T) {
	for _, requirement := range []string{"linux-bwrap", "HIDDEN", ""} {
		var raw providerRecord
		data := `{"id":"test","requirement":"` + requirement + `","requiresLinuxSandbox":true}`
		if err := json.Unmarshal([]byte(data), &raw); err != nil {
			t.Fatal(err)
		}
		payload, err := json.Marshal(raw.card(fields{}))
		if err != nil || strings.Contains(string(payload), "HIDDEN") ||
			strings.Contains(string(payload), `"requiresLinuxSandbox":true`) != (requirement == "linux-bwrap") {
			t.Fatalf("Некорректное требование для %q", requirement)
		}
	}
}
