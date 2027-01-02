package settings

import (
	"encoding/json"
	"strings"
	"testing"
)

const speechConfigPath = "/api/settings/speech"

// Ответ включает служебные поля. Проверяем, что проекция пропускает
// проверенные варианты формы и отсеивает произвольные поля сервера.
func driverPage(t *testing.T, data fields) string {
	t.Helper()
	raw, err := json.Marshal(fields{
		"settings": data,
		"capabilities": fields{
			"drivers": exampleSpeechInfo(data)["drivers"],
			"private": "HIDDEN",
			"video":   fields{"ready": true},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

// Пример должен показывать тот же пакет при сохранении и повторном
// открытии формы, включая независимые стандартные пресеты встречи.
func TestSpeechDriverExample(t *testing.T) {
	info := exampleSpeechInfo(fields{
		"engine":       "tinyasr",
		"quality":      "fast",
		"videoQuality": "accurate",
	})
	drivers := info["drivers"].([]speechDriver)
	if info["selected"] != "en-ru-uk" || drivers[0].Selected.Video != "large-v3-turbo" ||
		drivers[0].Selected.Dictation != "small" {
		t.Fatal(info)
	}
}

// Старое значение browser в записи машины оставляет Qt на Whisper.
// При выборе TinyASR для встреч настройки диктовки и её согласия не отправляются.
func TestSpeechDriverSelection(t *testing.T) {
	source := fields{
		"engine":             "browser",
		"videoEngine":        "whisper",
		"language":           "en",
		"videoLanguage":      nil,
		"model":              "small",
		"videoModel":         "medium",
		"browserAutoConsent": true,
	}
	raw := driverPage(t, source)
	query := Query{Kind: "read", Resource: "speech"}
	page := run(t, query, get(speechConfigPath, raw))
	expect(t, page, "")
	if page.Values["engine"] != "whisper" || page.Values["videoLanguage"] != "" {
		t.Fatal(page.Values)
	}
	info := page.Info.(fields)
	if info["videoReady"] != true || len(info["drivers"].([]speechDriver)) != 2 {
		t.Fatal(info)
	}
	query.Kind = "write"
	query.Before = fields{"videoEngine": "whisper", "videoLanguage": ""}
	query.Patch = fields{"videoEngine": "tinyasr", "videoLanguage": "uk"}
	saved := driverPage(t, merged(source, query.Patch))
	result := run(t, query, get(speechConfigPath, raw),
		send("POST", speechConfigPath, `{"videoEngine":"tinyasr","videoLanguage":"uk"}`, saved))
	expect(t, result, "")
	if result.Values["videoEngine"] != "tinyasr" || result.Values["model"] != "small" {
		t.Fatal(result.Values)
	}

	query.Patch = fields{"videoEngine": "other"}
	expect(t, run(t, query, get(speechConfigPath, raw)), "invalid")

	query.Patch = fields{"videoEngine": "tinyasr"}
	expect(t, run(t, query, get(speechConfigPath, `{"settings":{"videoEngine":"whisper"}}`)), "invalid")
}

// Несогласованная версия или модель блокируют форму до нового чтения.
// Дублированный идентификатор не должен адресовать чужой установщик.
func TestSpeechDriverCatalogValidation(t *testing.T) {
	raw := driverPage(t, fields{"engine": "tinyasr", "videoEngine": "whisper"})
	for _, change := range [][2]string{
		{`"api":1`, `"api":2`},
		{`"id":"tinyasr"`, `"id":"whisper"`},
		{`"label":"Whisper"`, `"label":"<html>"`},
		{`"dictation":"medium"`, `"dictation":"missing"`},
		{`"en-ru-uk"`, `"../../other"`},
	} {
		expect(t, speech([]byte(strings.Replace(raw, change[0], change[1], 1))), "invalid")
	}
}

// Карточка каждого движка опрашивает свой журнал. Действия для одного
// движка не передают путь, ключи другого движка или параметры CUDA.
func TestSpeechDriverInstallation(t *testing.T) {
	const pending = `{"installed":false,"managed":true,"job":null}`
	query := Query{Kind: "read", Resource: "speechInstallation", ID: "tinyasr"}
	expect(t, run(t, query, get(speechInstallPath+"?driver=tinyasr", pending)), "")

	query.Kind = "action"
	query.Action = "install"
	query.Target = "en-ru-uk"
	expect(t, run(t, query, send("POST", speechInstallPath+"/install",
		`{"driver":"tinyasr","modelId":"en-ru-uk"}`, pending)), "")

	query.Action = "uninstall"
	query.Target = ""
	expect(t, run(t, query, send("POST", speechInstallPath+"/uninstall", `{"driver":"tinyasr"}`, pending)), "")

	query.ID = "../whisper"
	expect(t, run(t, query), "invalid")
}
