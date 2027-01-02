package settings

import (
	"slices"
	"strings"
)

// Драйвер описывает варианты существующих полей. Код, пути и содержимое
// диагностик сервера в эту проекцию не входят.
type speechDriver struct {
	API          int      `json:"api"`
	ID           string   `json:"id"`
	Label        string   `json:"label"`
	Scenarios    []string `json:"scenarios"`
	Languages    []string `json:"languages"`
	Models       []string `json:"models"`
	DefaultModel string   `json:"defaultModel"`
	ReadyModels  []string `json:"readyModels"`
	Options      []string `json:"options"`
	Selected     struct {
		Dictation string `json:"dictation"`
		Video     string `json:"video"`
	} `json:"selected"`
}

// Несогласованный каталог не должен предлагать установку модели от другого
// движка. Дубликаты идентификаторов и неизвестная версия требуют обновления.
func validSpeechDrivers(drivers []speechDriver) bool {
	if len(drivers) == 0 || len(drivers) > 32 {
		return false
	}

	seen := map[string]bool{}
	for _, driver := range drivers {
		if driver.API != 1 || !speechID(driver.ID) || seen[driver.ID] || driver.ID == "browser" ||
			!text(64)(driver.Label) || strings.TrimSpace(driver.Label) == "" ||
			strings.ContainsAny(driver.Label, "<>\r\n") || !driver.validCatalog() {
			return false
		}

		seen[driver.ID] = true
	}
	return true
}

// Разделы формы и языки ограничены возможностями клиента. Имена моделей
// и выбор пресетов определяет сервер для каждой платформы.
func (driver speechDriver) validCatalog() bool {
	if !slices.Contains(driver.Models, driver.DefaultModel) || len(driver.Models) > 128 ||
		len(driver.Scenarios) == 0 || len(driver.Languages) == 0 {
		return false
	}
	for _, name := range driver.Models {
		if name == "" || !speechModelID(name) {
			return false
		}
	}
	for _, name := range driver.ReadyModels {
		if !slices.Contains(driver.Models, name) {
			return false
		}
	}
	for _, scenario := range driver.Scenarios {
		model := driver.Selected.Dictation
		if scenario == "video" {
			model = driver.Selected.Video
		} else if scenario != "dictation" {
			return false
		}
		if !slices.Contains(driver.Models, model) {
			return false
		}
	}
	for _, language := range driver.Languages {
		if !speechRules["language"](language) {
			return false
		}
	}
	for _, option := range driver.Options {
		if !oneOf("quality", "model", "compute", "dictionary", "context", "vad")(option) {
			return false
		}
	}
	return true
}

// Перед записью проверяем выбор повторно по свежему ответу. Старый сервер
// принимает только прежние параметры Whisper без переключения драйвера.
func validSpeechChoice(page Reply, patch fields) bool {
	info, _ := page.Info.(fields)
	drivers, _ := info["drivers"].([]speechDriver)
	for key, scenario := range map[string]string{"engine": "dictation", "videoEngine": "video"} {
		if id, changed := patch[key]; changed && !slices.ContainsFunc(drivers, func(driver speechDriver) bool {
			return id == driver.ID && slices.Contains(driver.Scenarios, scenario)
		}) {
			return false
		}
	}

	for _, key := range []string{"model", "videoModel"} {
		model, changed := patch[key].(string)
		if !changed || model == "" || len(drivers) == 0 && legacyModel(model) {
			continue
		}
		if !slices.ContainsFunc(drivers, func(driver speechDriver) bool {
			return slices.Contains(driver.Options, "model") && slices.Contains(driver.Models, model)
		}) {
			return false
		}
	}
	return true
}

// Автономный пример показывает оба сценария без обращения к сети.
// Установка в демоверсии отключена независимо от выбранной модели.
func exampleSpeechInfo(values fields) fields {
	drivers := []speechDriver{
		{
			API:          1,
			ID:           "whisper",
			Label:        "Whisper",
			Scenarios:    []string{"dictation", "video"},
			Languages:    []string{"ru", "en", "uk", "auto"},
			Models:       []string{"small", "medium", "large-v3", "large-v3-turbo"},
			DefaultModel: "medium",
			Options:      []string{"quality", "model", "compute", "dictionary", "context", "vad"},
		},
		{
			API:          1,
			ID:           "tinyasr",
			Label:        "Telegram TinyASR",
			Scenarios:    []string{"dictation", "video"},
			Languages:    []string{"ru", "en", "uk", "auto"},
			Models:       []string{"en-ru-uk"},
			DefaultModel: "en-ru-uk",
			Options:      []string{"dictionary"},
		},
	}

	selected := legacySpeechModel(values, false)
	for index := range drivers {
		driver := &drivers[index]
		driver.Selected.Dictation = driver.DefaultModel
		driver.Selected.Video = driver.DefaultModel
		driver.ReadyModels = []string{}
		if driver.ID == "whisper" {
			driver.Selected.Dictation = legacySpeechModel(values, false)
			driver.Selected.Video = legacySpeechModel(values, true)
		}
		if driver.ID == values["engine"] {
			selected = driver.Selected.Dictation
		}
	}

	return fields{"ready": false, "selected": selected, "drivers": drivers}
}
