//go:build linux && !android

package settings

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
)

const sourceURL = "https://example.org/plugins/report.git"
const packageID = "62af0ec1-49f4-4d85-a4da-3ecaf121fe23"
const sourceSHA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
const sourceToken = sourceSHA + "bbbbbbbbbbbbbbbbbbbbbbbb"
const sourceTarget = `{"version":"1.0.0","sha":"` + sourceSHA + `"}`

// Путь и подтверждение зависят от стадии операции. Серверный job переживает
// закрытие клиента, чтение не должно повторно запускать ни одну мутацию.
func TestPackageReview(t *testing.T) {
	const source = `{"url":"` + sourceURL + `"}`
	const list = `{"source":` + source + `,"versions":[` + sourceTarget + `]}`
	q := Query{
		Kind: "action", Resource: "packages", Action: "versions",
		Input: map[string]string{"url": sourceURL},
	}
	expect(t, run(t, q, send("POST", packagesPath+"/versions", source, list)), "")
	q.Action = "prepare"
	q.ID = "report"
	q.Input["version"] = "1.0.0"
	q.Input["sha"] = sourceSHA
	const body = `{"expectedId":"report","version":"1.0.0",
		"url":"` + sourceURL + `","expectedSha":"` + sourceSHA + `"}`
	const started = `{"job":{"id":"` + packageID + `","kind":"install","status":"running"}}`
	expect(t, run(t, q, send("POST", packagesPath+"/jobs", body, started)), "")
	q.Action = "update"
	const update = `{"version":"1.0.0","expectedSha":"` + sourceSHA + `"}`
	expect(t, run(t, q, send("POST", packagesPath+"/plugins/report/update", update, started)), "")

	const ready = `{"job":{"id":"` + packageID + `","kind":"install","pluginId":"report","status":"ready",
		"reviewToken":"` + sourceToken + `","preview":{"id":"report","version":"1.0.0","source":` + source + `,
		"target":` + sourceTarget + `,"replaces":{"kind":"none"},"warnings":[]},"trace":"HIDDEN"}}`
	const current = packagesPath + "/jobs/current"
	result := run(t, Query{Kind: "read", Resource: "packages"}, get(current, ready))
	expect(t, result, "")
	if result.Info.(packageState).Job.Token != sourceToken {
		t.Fatal("Пользователь не сможет подтвердить подготовленный пакет")
	}
	for _, bad := range []string{
		strings.Replace(ready, sourceURL, "https://user:HIDDEN@example.org/project", 1),
		strings.Replace(ready, `"kind":"install"`, `"kind":"install","replaceModified":true`, 1),
		strings.Replace(ready, `"pluginId":"report"`, `"pluginId":"other"`, 1),
	} {
		blocked := run(t, Query{Kind: "read", Resource: "packages"}, get(current, bad))
		expect(t, blocked, "")
		if blocked.Info.(packageState).Job.Token != "" {
			t.Fatal("Нельзя подтверждать изменённый пакет")
		}
	}

	q.ID, q.Action, q.Target = "", "apply", packageID
	q.Input = map[string]string{"token": sourceToken}
	const applied = `{"job":{"id":"` + packageID + `","kind":"install","status":"done"}}`
	const path = packagesPath + "/jobs/" + packageID
	const apply = `{"reviewToken":"` + sourceToken + `"}`
	expect(t, run(t, q, send("POST", path+"/apply", apply, applied)), "")
	q.Action = "cancel"
	const cancelled = `{"job":{"id":"` + packageID + `","kind":"install","status":"cancelled"}}`
	expect(t, run(t, q, send("POST", path+"/cancel", "{}", cancelled)), "")
}

// Без явного ответа о текущем задании не предлагаем начать второе.
// Пустой ответ допустим только для текущего задания и только при чтении.
func TestPackageNoJob(t *testing.T) {
	const empty = `{"job":null,"recoveryError":null}`
	expect(t, packageStatus([]byte(empty), "", true), "")
	expect(t, packageStatus([]byte(empty), packageID, true), "invalid")
	expect(t, packageStatus([]byte(empty), "", false), "invalid")
	for _, broken := range []string{"{}", "null", `{"job":{}}`} {
		expect(t, packageStatus([]byte(broken), "", true), "invalid")
	}
}

// Окно не предоставляет команду исполнения git или общий доступ к URL.
// Проверяем оба формата SSH и отказ в передаче секретов через адрес.
func TestPackageSource(t *testing.T) {
	for _, source := range []string{sourceURL, "git@example.org:report.git", "ssh://git@example.org/report"} {
		if !gitSource(source) {
			t.Error("Штатный адрес не распознан", source)
		}
	}
	for _, source := range []string{
		"https://user:pass@example.org/repo", "file:///repo", "ssh://user:pass@example.org/r",
		"git@example.org:../repo", "https://example.org/repo?secret=HIDDEN", "-url", "",
	} {
		q := Query{
			Kind:     "action",
			Resource: "packages",
			Action:   "versions",
			Input:    map[string]string{"url": source},
		}
		expect(t, run(t, q), "invalid")
	}

	q := Query{Kind: "action", Resource: "packages", Action: "apply", Target: packageID}
	for _, token := range []string{"", "wrong", fmt.Sprintf("%064d", 0) + "a"} {
		q.Input = map[string]string{"token": token}
		expect(t, run(t, q), "invalid")
	}
}

// Недоступность установки из Git не маскирует сбой журнала. Даже при
// неизвестном коде передаём наличие отказа и не показываем его сырой текст.
func TestPackagePlatform(t *testing.T) {
	for _, code := range []string{"platform_unsupported", "recovery_required", "HIDDEN"} {
		raw := `{"job":null,"recoveryError":{"code":"` + code + `","message":"HIDDEN","unsupported":true}}`
		result := packageStatus([]byte(raw), "", true)
		expect(t, result, "")
		payload, err := json.Marshal(result.Info)
		if err != nil || strings.Contains(string(payload), "HIDDEN") ||
			result.Info.(packageState).Recovery == nil ||
			strings.Contains(string(payload), `"unsupported":true`) != (code == "platform_unsupported") {
			t.Fatalf("Некорректная причина недоступности установки для %q", code)
		}
	}
}
