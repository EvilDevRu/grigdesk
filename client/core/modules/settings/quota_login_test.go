//go:build linux && !android

package settings

import (
	"fmt"
	"strings"
	"testing"
)

// Доступ к повторному входу должен зависеть от сервиса и тарифа.
// Даже у Individual не показываем кнопку без активного ключа и мастера.
func TestQuotaLoginAvailable(t *testing.T) {
	const catalog = `{"providers":[{"id":"qwen","browserCredentials":{
		"name":"QwenCloud","origin":"https://account.qwencloud.com"},"credentials":[
		{"env":"GRIGDESK_QWEN_SERVICE","value":"qwencloud-token"},
		{"env":"GRIGDESK_QWENCLOUD_PLAN_EDITION","value":"individual"},
		{"env":"DASHSCOPE_API_KEY","set":true,"preview":"HIDDEN"}]}]}`
	q := Query{Kind: "read", Resource: "providers"}

	for _, response := range []string{
		catalog,
		strings.Replace(catalog, "individual", "team", 1),
		strings.Replace(catalog, "qwencloud-token", "qwencloud-intl", 1),
		strings.Replace(catalog, "true", "false", 1),
		strings.Replace(catalog, "account.qwencloud.com", "example.test", 1),
		strings.Replace(catalog, "browserCredentials", "unused", 1),
	} {
		result := run(t, q, get("/api/providers?wait=1", response))
		expect(t, result, "")
		card := result.Items.([]provider)[0]
		if (card.QuotaLogin == "QwenCloud") != (response == catalog) {
			t.Fatal(card)
		}
	}
}

// Вход не принимает ключ из окна. При подтверждении сверяем именно
// действующий ключ аккаунта, остальные игнорируем независимо от порядка.
func TestQuotaLogin(t *testing.T) {
	const path = "/api/providers/qwen/browser-credentials"
	const id = "00000000-0000-4000-8000-000000000001"
	const start = `{"action":"start"}`
	const link = "https://account.qwencloud.com/verify"
	const opening = `{"state":"open","attemptId":"` + id + `","retryMs":1250,"url":"%s","token":"HIDDEN"}`
	const poll = `{"action":"poll","attemptId":"` + id + `"}`
	const keys = `{"state":"ready","keys":[{"id":"other"},{"id":"current","current":true,"preview":"HIDDEN"}]}`
	const save = `{"action":"save","attemptId":"` + id + `","keyId":"current"}`
	q := Query{Kind: "action", Resource: "quotaLogin", ID: "qwen", Action: "start"}
	result := run(t, q, send("POST", path, start, fmt.Sprintf(opening, link)))
	expect(t, result, "")
	if info := result.Info.(fields); info["attemptId"] != id || info["url"] != link || info["retryMs"] != 1250 {
		t.Fatal(info)
	}

	for _, address := range []string{
		"http://account.qwencloud.com",
		"https://user@account.qwencloud.com",
		"https://account.qwencloud.com.example.test",
	} {
		expect(t, run(t, q, send("POST", path, start, fmt.Sprintf(opening, address))), "invalid")
	}

	q.Target, q.Action = id, "poll"
	wait := run(t, q, send("POST", path, poll, `{"state":"waiting","retryMs":4000}`))
	expect(t, wait, "")
	if wait.Info.(fields)["retryMs"] != 4000 {
		t.Fatal(wait)
	}
	expect(t, run(t, q, send("POST", path, poll, `{"state":"waiting","retryMs":0}`)), "invalid")
	expect(t, run(t, q, send("POST", path, poll, keys)), "")
	for _, response := range []struct {
		name   string
		status int
		body   string
		reason string
	}{
		{"unavailable", 409, `{"error":"unavailable"}`, "prefQuotaUnavailable"},
		{"unsupported", 404, `{"error":"unsupported"}`, "prefQuotaUnavailable"},
		{"missing_route", 404, `{}`, "prefQuotaUnavailable"},
		{"expired_token", 409, `{"error":"expired_token"}`, "prefQuotaExpired"},
	} {
		t.Run(response.name, func(t *testing.T) {
			step := send("POST", path, poll, response.body)
			step.status = response.status
			expect(t, run(t, q, step), response.reason)
		})
	}

	q.Action = "save"
	expect(t, run(t, q, send("POST", path, poll, strings.Replace(keys, "true", "false", 1))), "prefQuotaAccount")
	expect(t, run(t, q, send("POST", path, poll, keys), send("POST", path, save, `{"state":"saved"}`)), "")
	conflict := send("POST", path, save, `{"error":"conflict","details":"HIDDEN"}`)
	conflict.status = 409
	expect(t, run(t, q, send("POST", path, poll, keys), conflict), "settingsConflict")
	q.Input = map[string]string{"key": "HIDDEN"}
	expect(t, run(t, q), "invalid")

	q.Input, q.Action = nil, "cancel"
	const cancel = `{"action":"cancel","attemptId":"` + id + `"}`
	expect(t, run(t, q, send("POST", path, cancel, `{"state":"cancelled"}`)), "")
	q.ID = "other"
	expect(t, run(t, q), "invalid")
}
