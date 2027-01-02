package settings

import (
	"encoding/json"
)

var quality = oneOf("fast", "balanced", "accurate")
var legacyModel = oneOf("", "small", "medium", "large-v3", "large-v3-turbo")

var speechID = pattern(`^[a-z][a-z0-9-]{0,47}$`)
var speechModelID = pattern(`^([A-Za-z0-9][A-Za-z0-9_.-]{0,95})?$`)

var speechRules = map[string]rule{
	"engine":                  speechID,
	"videoEngine":             speechID,
	"videoLanguage":           oneOf("", "ru", "en", "uk", "auto"),
	"language":                oneOf("ru", "en", "uk", "auto"),
	"quality":                 quality,
	"videoQuality":            quality,
	"dictionary":              text(800),
	"device":                  oneOf("auto", "cpu", "cuda"),
	"model":                   speechModelID,
	"videoModel":              speechModelID,
	"computeType":             oneOf("", "int8", "int8_float16", "float16", "float32"),
	"conditionOnPreviousText": boolean,
	"vadSilenceMs":            number(100, 5000),
	"resident":                boolean,
	"keepAliveMin":            number(0, 60),
}

// Сервер до появления каталога сообщал только выбранную модель диктовки.
// Для такого сервера и деморежима сохраняем прежний расчёт по пресету.
func legacySpeechModel(values fields, video bool) string {
	model, quality := "model", "quality"
	if video {
		model, quality = "videoModel", "videoQuality"
	}

	if id, ok := values[model].(string); ok && id != "" && legacyModel(id) {
		return id
	}

	switch values[quality] {
	case "fast":
		return "small"
	case "accurate":
		return "large-v3-turbo"
	}
	return "medium"
}

// Контракт модели речи использует null для возврата к пресету.
// В поле выбора такой вариант представлен пустой строкой.
func speech(raw []byte) Reply {
	var reply struct {
		Settings     fields
		Capabilities struct {
			Local            struct{ Ready bool }
			Cuda             struct{ State string }
			DictationBackend string
			WindowsWhisper   bool
			DictationModel   string
			Drivers          []speechDriver
			Video            struct{ Ready *bool }
		}
	}
	if json.Unmarshal(raw, &reply) != nil || reply.Settings == nil {
		return failure("invalid")
	}
	for _, key := range []string{"model", "videoModel", "computeType", "videoLanguage"} {
		if value, ok := reply.Settings[key]; ok && value == nil {
			reply.Settings[key] = ""
		}
	}
	// Исторический режим browser касался браузера. Присланный Qt файл
	// при этом значении всегда распознаёт штатный драйвер Whisper.
	if reply.Settings["engine"] == "browser" {
		reply.Settings["engine"] = "whisper"
	}

	result := project(reply.Settings, speechRules)
	selected := reply.Capabilities.DictationModel
	if selected == "" || !legacyModel(selected) {
		selected = legacySpeechModel(reply.Settings, false)
	}
	windows := reply.Capabilities.WindowsWhisper || reply.Capabilities.DictationBackend == "windows-whisper"
	info := fields{
		"ready":    reply.Capabilities.Local.Ready,
		"windows":  windows,
		"selected": selected,
	}
	if drivers := reply.Capabilities.Drivers; drivers != nil {
		if !validSpeechDrivers(drivers) {
			return failure("invalid")
		}

		info["drivers"] = drivers
		if reply.Capabilities.Video.Ready != nil {
			info["videoReady"] = *reply.Capabilities.Video.Ready
		}
		for _, driver := range drivers {
			if result.Values["engine"] == driver.ID {
				info["selected"] = driver.Selected.Dictation
			}
		}
	}

	state := reply.Capabilities.Cuda.State
	if oneOf("ready", "no_device", "missing_library", "probe_failed")(state) {
		info["cuda"] = state
	}
	result.Info = info
	return result
}

// Очищаем только явно снятые переопределения. Очистка словаря остаётся
// пустой строкой, отдельные согласия браузера не входят в поля Qt.
func speechPatch(_ fields, patch fields) fields {
	for _, key := range []string{"model", "videoModel", "computeType", "videoLanguage"} {
		if patch[key] == "" {
			patch[key] = nil
		}
	}
	return patch
}
