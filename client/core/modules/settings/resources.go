package settings

import (
	"encoding/json"
	"regexp"
	"strings"
)

var resources = map[string]resource{
	"prefs": {
		path:   "/api/settings/prefs",
		method: "POST",
		decode: preferences,
		encode: preferencesPatch,
		rules:  prefRules,
	},
	"speech": {
		path:   "/api/settings/speech",
		method: "POST",
		decode: speech,
		encode: speechPatch,
		rules:  speechRules,
	},
	"vpn": {
		path:   "/api/system/vpn-gate",
		method: "PUT",
		decode: vpnGate,
		encode: merged,
		rules:  vpnRules,
	},
	"autostart": {
		path:   "/api/system/launcher",
		method: "PUT",
		decode: launcher,
		rules:  map[string]rule{"enabled": boolean},
	},
	"logging": {
		path:   "/api/settings/factory-debug",
		method: "POST",
		decode: logging,
		encode: loggingPatch,
		rules:  map[string]rule{"level": logLevel},
	},
}

var modelSpeed = oneOf("", "standard", "fast", "ultrafast")

var prefRules = map[string]rule{
	"providerUsageAutoRefresh": boolean,
	"gitRefreshBeforeRun":      boolean,
	"pipelineAutoStart":        boolean,
	"chatLiveSessions":         boolean,
	"chatAutoContinue":         boolean,
	"chatTitleEnabled":         boolean,
	"chatTitleModel":           modelKey,
	"chatTitleEffort":          text(32),
	"chatTitleSpeed":           modelSpeed,
	"showAllModels":            boolean,
	"httpCompression":          boolean,
	"chatAutoCompactWindow":    number(0, 2147483647),
	"stageAutoCompactWindow":   number(0, 2147483647),
	"runSilenceWindow":         number(0, 2147483647),
	"arbiterAuto":              boolean,
	"arbiterAutoApply":         boolean,
	"arbiterAutoGates":         boolean,
	"arbiterAutoPublish":       boolean,
	"arbiterModel":             modelKey,
	"arbiterEffort":            text(32),
	"arbiterSpeed":             modelSpeed,
}

// Разделителем служит только первая косая черта. Пустое значение
// возвращает автоматический выбор модели серверу.
func modelKey(value any) bool {
	if value == "" {
		return true
	}
	key, ok := value.(string)
	provider, name, found := strings.Cut(key, "/")
	return ok && found && identifier.MatchString(provider) && name != "" && text(256)(name)
}

// Отбираем публичные поля формы. Ни настройки плагинов, ни произвольные
// вложенные данные машины не переходят в общий черновик или локальный профиль.
func project(data fields, rules map[string]rule) Reply {
	selected := fields{}
	for key, check := range rules {
		if value, exists := data[key]; exists && check(value) {
			selected[key] = value
		}
	}
	if len(selected) == 0 {
		return failure("invalid")
	}
	return Reply{Values: selected}
}

// Незаполненный выбор возвращает автоматический режим. Разделяем только
// исполнителя и модель, не разбивая непрозрачный идентификатор самой модели.
func preferenceModel(ref any) (string, bool) {
	if ref == nil {
		return "", true
	}
	value, ok := ref.(map[string]any)
	if !ok || !validModel(value, false) {
		return "", false
	}
	return value["provider"].(string) + "/" + value["model"].(string), true
}

func preferenceRef(value any) any {
	key, _ := value.(string)
	if provider, name, ok := strings.Cut(key, "/"); ok {
		return fields{"provider": provider, "model": name}
	}
	return nil
}

// На сервере модели арбитра и названий чатов хранятся во вложенных объектах.
// В черновике устройства у каждого параметра отдельное значение и адрес.
func preferences(raw []byte) Reply {
	var data fields
	if json.Unmarshal(raw, &data) != nil || data == nil {
		return failure("invalid")
	}
	arbiter, ok := data["arbiter"].(map[string]any)
	for _, key := range []string{
		"arbiterAuto", "arbiterAutoApply", "arbiterAutoGates", "arbiterAutoPublish",
		"arbiterEffort", "arbiterSpeed", "arbiterModel",
		"chatTitleEnabled", "chatTitleModel", "chatTitleEffort", "chatTitleSpeed",
	} {
		delete(data, key)
	}
	if ok && boolean(arbiter["auto"]) && text(32)(arbiter["effort"]) {
		ref, exists := arbiter["modelRef"]
		if key, valid := preferenceModel(ref); exists && valid {
			data["arbiterAuto"] = arbiter["auto"]
			data["arbiterAutoApply"] = arbiter["autoApply"]
			data["arbiterAutoGates"] = arbiter["autoGates"]
			data["arbiterAutoPublish"] = arbiter["autoPublish"]
			data["arbiterEffort"] = arbiter["effort"]
			data["arbiterSpeed"] = arbiter["speed"]
			data["arbiterModel"] = key
		}
	}
	if title, ok := data["chatTitle"].(map[string]any); ok {
		ref, exists := title["modelRef"]
		if key, valid := preferenceModel(ref); exists && valid {
			data["chatTitleEnabled"] = title["enabled"]
			data["chatTitleModel"] = key
			data["chatTitleEffort"] = title["effort"]
			data["chatTitleSpeed"] = title["speed"]
		}
	}
	return project(data, prefRules)
}

// В POST передаём только затронутые предпочтения. Пустая модель означает
// снятие выбора, а символы / в имени модели сохраняются без изменений.
func preferencesPatch(before, patch fields) fields {
	all := merged(before, patch)
	result := fields{}
	title := fields{}
	for key, value := range patch {
		switch key {
		case "chatTitleEnabled":
			title["enabled"] = value
			continue
		case "chatTitleModel":
			title["modelRef"] = preferenceRef(value)
			title["effort"] = all["chatTitleEffort"]
			title["speed"] = all["chatTitleSpeed"]
			continue
		case "chatTitleEffort":
			title["effort"] = value
			continue
		case "chatTitleSpeed":
			title["speed"] = value
			continue
		}
		if !strings.HasPrefix(key, "arbiter") {
			result[key] = value
			continue
		}
		arbiter := fields{
			"auto":     all["arbiterAuto"],
			"modelRef": preferenceRef(all["arbiterModel"]),
			"effort":   all["arbiterEffort"],
		}
		// Не подставляем отсутствующие поля старого сервера. Незатронутые
		// значения этих полей берём из свежего снимка перед отправкой.
		if value, ok := all["arbiterSpeed"].(string); ok {
			arbiter["speed"] = value
		}
		if value, ok := all["arbiterAutoApply"].(bool); ok {
			arbiter["autoApply"] = value
		}
		if value, ok := all["arbiterAutoGates"].(bool); ok {
			arbiter["autoGates"] = value
		}
		if value, ok := patch["arbiterAutoPublish"].(bool); ok {
			// Разрешение на публикацию передаём только при прямом изменении поля.
			// Старая вкладка не должна вернуть уже отозванное согласие.
			arbiter["autoPublish"] = value
		}
		result["arbiter"] = arbiter
	}
	if len(title) > 0 {
		result["chatTitle"] = title
	}
	return result
}

var quality = oneOf("fast", "balanced", "accurate")
var model = oneOf("", "small", "medium", "large-v3", "large-v3-turbo")

var speechRules = map[string]rule{
	"language":                oneOf("ru", "en", "auto"),
	"quality":                 quality,
	"videoQuality":            quality,
	"dictionary":              text(800),
	"device":                  oneOf("auto", "cpu", "cuda"),
	"model":                   model,
	"videoModel":              model,
	"computeType":             oneOf("", "int8", "int8_float16", "float16", "float32"),
	"conditionOnPreviousText": boolean,
	"vadSilenceMs":            number(100, 5000),
	"resident":                boolean,
	"keepAliveMin":            number(0, 60),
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
			DictationModel   string
		}
	}
	if json.Unmarshal(raw, &reply) != nil || reply.Settings == nil {
		return failure("invalid")
	}
	for _, key := range []string{"model", "videoModel", "computeType"} {
		if value, ok := reply.Settings[key]; ok && value == nil {
			reply.Settings[key] = ""
		}
	}
	result := project(reply.Settings, speechRules)
	selected := reply.Capabilities.DictationModel
	if selected == "" || !model(selected) {
		selected, _ = reply.Settings["model"].(string)
		if selected == "" || !model(selected) {
			selected = "medium"
			switch reply.Settings["quality"] {
			case "fast":
				selected = "small"
			case "accurate":
				selected = "large-v3-turbo"
			}
		}
	}
	info := fields{
		"ready":    reply.Capabilities.Local.Ready,
		"windows":  reply.Capabilities.DictationBackend == "windows-whisper",
		"selected": selected,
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
	for _, key := range []string{"model", "videoModel", "computeType"} {
		if patch[key] == "" {
			patch[key] = nil
		}
	}
	return patch
}

// Шаблоны определяет клиент при создании деклараций формы.
// Проверка отклоняет нестроковые значения без приведения типов.
func pattern(expression string) rule {
	match := regexp.MustCompile(expression)
	return func(value any) bool {
		s, ok := value.(string)
		return ok && match.MatchString(s)
	}
}

var vpnRules = map[string]rule{
	"requireVpn": boolean,
	"iface":      pattern(`^[A-Za-z0-9_.:+-]{0,15}$`),
	"probe":      pattern(`^[A-Za-z0-9.:%-]{0,64}$`),
}

// Ворота проверяются при следующем запуске. Состояние запущенного процесса
// и параметры файла показываем отдельно и не передаём служебные поля обратно.
func vpnGate(raw []byte) Reply {
	var data fields
	if json.Unmarshal(raw, &data) != nil {
		return failure("invalid")
	}
	result := project(data, vpnRules)
	if len(result.Values) != len(vpnRules) {
		return failure("invalid")
	}
	active, _ := data["active"].(map[string]any)
	result.Info = fields{
		"restart": data["restartRequired"] == true,
		"active":  project(active, vpnRules).Values,
	}
	return result
}

// Отсутствие службы отличается от выключенного автозапуска. Недоступное
// действие блокируется и в форме, и при повторной сверке перед записью.
func launcher(raw []byte) Reply {
	var data struct{ Autostart struct{ Unit, Mode string } }
	if json.Unmarshal(raw, &data) != nil || data.Autostart.Unit == "" {
		return failure("invalid")
	}
	result := Reply{Info: fields{"mode": data.Autostart.Mode}}
	if data.Autostart.Mode != "unavailable" && oneOf("enabled", "disabled")(data.Autostart.Unit) {
		result.Values = fields{"enabled": data.Autostart.Unit == "enabled"}
	}
	return result
}

var logLevel = oneOf("inherit", "off", "errors", "decisions", "verbose")

// Заданный уровень журнала и фактически действующий могут различаться.
// В черновике разрешено редактировать только первый.
func logging(raw []byte) Reply {
	var data struct{ Configured, Effective string }
	if json.Unmarshal(raw, &data) != nil || !logLevel(data.Configured) || !logLevel(data.Effective) {
		return failure("invalid")
	}
	return Reply{
		Values: fields{"level": data.Configured},
		Info:   fields{"effective": data.Effective},
	}
}

// Наследование возвращает управление среде запуска. Сервер ожидает
// команду снятия переопределения, а не новый уровень журнала.
func loggingPatch(_ fields, patch fields) fields {
	if patch["level"] == "inherit" {
		return fields{"clear": true}
	}
	return patch
}
