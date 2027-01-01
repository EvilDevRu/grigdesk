//go:build linux && !android

package settings

import "testing"

// Запись отсутствует в очереди общих настроек. Смена канала до подтверждения
// блокирует команду и не требует передачи токена прежнего подключения.
func TestChannelConnection(t *testing.T) {
	const service = "/api/github"
	const off = `{"configured":false,"connection":"disconnected"}`
	const on = `{"configured":true,"connection":"connected","repositoryId":"12",
		"fullName":"test/bugs","secret":"HIDDEN"}`
	query := Query{Kind: "action", Resource: "github", Action: "connect", Input: map[string]string{
		"token": "HIDDEN", "owner": "test", "repo": "bugs",
	}}
	expect(t, run(t, query, get(service+"/status", off),
		send("POST", service+"/connect", `{"token":"HIDDEN","owner":"test","repo":"bugs"}`, on)), "")
	missing := send("POST", service+"/connect", `{"token":"HIDDEN","owner":"test","repo":"bugs"}`,
		`{"error":"github_callback_unconfigured","message":"HIDDEN"}`)
	missing.status = 409
	expect(t, run(t, query, get(service+"/status", off), missing), "githubCallback")
	expect(t, run(t, query, get(service+"/status", on)), "settingsConflict")
	query.Action, query.Target = "disconnect", "11"
	expect(t, run(t, query, get(service+"/status", on)), "settingsConflict")
	query.Target = "12"
	expect(t, run(t, query, get(service+"/status", on), send("POST", service+"/disconnect", "{}", off)), "")
}

// Маска токена и подпись личного чата не нужны форме. Для повторной
// проверки сохранённого бота используется пустой запрос без ввода секрета.
func TestBotStatus(t *testing.T) {
	const path = "/api/telegram/status"
	const snapshot = `{"bot":{"configured":true,"username":"example","botId":1234,"tokenHint":"HIDDEN"},
		"poll":{"conflict":true},"pult":{"chatTitle":"HIDDEN"},"connection":"degraded"}`
	query := Query{Kind: "read", Resource: "telegram"}
	result := run(t, query, get(path, snapshot))
	expect(t, result, "")
	info := result.Info.(channel)
	if !info.Conflict || info.Name != "@example" || info.Account != "1234" {
		t.Fatal(info)
	}
	query.Kind, query.Action, query.Target = "action", "recheck", info.Account
	expect(t, run(t, query, get(path, snapshot),
		send("POST", "/api/telegram/recheck", "{}", `{"ok":true,"bot":{"tokenHint":"HIDDEN"}}`)), "")
	query.Action = "connect"
	query.Input = map[string]string{"token": "  "}
	expect(t, run(t, query), "invalid")
}
