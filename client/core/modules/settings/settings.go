// Package settings связывает черновик окна с отдельными ресурсами выбранной машины.
// В окно возвращаются только поля формы, не исходные файлы или ответы настроек.
package settings

import (
	"context"
	"encoding/json"
	"maps"
	"reflect"
	"regexp"
	"strings"
	"time"

	"grigdesk.local/tools/client/core/incoming"
	"grigdesk.local/tools/client/core/internal/directory"
	"grigdesk.local/tools/client/core/platform/transport"
)

type fields map[string]any

type Query struct {
	Kind     string
	Resource string
	ID       string
	Before   fields
	Patch    fields
	Action   string
	Target   string
	Revision int64
	Protocol int
	Step     string
	Input    map[string]string
}

type Reply struct {
	Image     []byte `json:"image,omitempty"`
	Values    fields `json:"values,omitempty"`
	Info      any    `json:"info,omitempty"`
	Items     any    `json:"items,omitempty"`
	Error     string `json:"error,omitempty"`
	Unknown   bool   `json:"unknown,omitempty"`
	Operation string `json:"operation,omitempty"`
}

var identifier = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$`)

func failure(reason string) Reply {
	return Reply{Error: reason}
}

// До подтверждения сервер скачивает пакет (до десяти минут на команду npm),
// проверяет зависимости и повторяет распаковку. Запуск и опрос имеют свои сроки.
func Timeout(q Query) time.Duration {
	if q.Kind == "action" && q.Resource == "installation" && q.Action == "prepare" &&
		oneOf("install", "update", "reinstall")(q.Target) {
		return 12 * time.Minute
	}
	if q.Kind == "read" && q.Resource == "providers" {
		return directory.CatalogTimeout
	}
	if q.Resource == "providers" || q.Resource == "speech" || q.Kind == "action" {
		return 45 * time.Second
	}
	return 20 * time.Second
}

// Обмен не принимает от QML адреса, заголовки или методы. Повторять запись
// после обрыва нельзя, даже если отказал только разбор подтверждения.
func exchange(ctx context.Context, port int, method, path string, body any) ([]byte, string) {
	var data []byte
	if method != "GET" {
		var err error
		data, err = json.Marshal(body)
		if err != nil {
			return nil, "invalid"
		}
	}
	options := transport.Options{
		MIME: "application/json",
		ErrorCodes: map[string]string{
			"no_mcp":                  "settingsNoMcp",
			"access_busy":             "settingsBusy",
			"expired_token":           "prefQuotaExpired",
			"access_denied":           "prefQuotaDenied",
			"key_account_conflict":    "prefQuotaAccount",
			"invalid_key":             "prefQuotaAccount",
			"conflict":                "settingsConflict",
			"profile_in_use":          "settingsBusy",
			"tracker_context_changed": "settingsConflict",
			"tracker_token_invalid":   "prefTokenInvalid",
			"stale_revision":          "settingsConflict",
			"stale_step":              "settingsConflict",
			"plugin_change_busy":      "settingsBusy",
			"install_busy":            "settingsBusy",
			"provider_in_use":         "prefInstallHeld",
			"busy":                    "settingsBusy",
			"preparation_invalid":     "settingsConflict",
			"preparation_changed":     "settingsConflict",
			"preparation_expired":     "settingsConflict",
			"preparation_consumed":    "settingsConflict",
			"recovery_not_resolved":   "prefRecoveryRequired",
			"plugin_busy":             "settingsBusy",
			"local_changes":           "prefLocalChanges",
			"preview_stale":           "settingsConflict",
			"checkout_mismatch":       "settingsConflict",
			"telegram_bad_token":      "prefTokenInvalid",
			"telegram_invalid_token":  "prefTokenInvalid",
			"source_url_invalid":      "prefSourceInvalid",
			"source_no_versions":      "prefNoVersions",
			"version_installed":       "prefAlreadyInstalled",
			"version_not_found":       "prefNoVersions",
			"manifest_incompatible":   "prefIncompatible",
			"recovery_required":       "prefRecoveryRequired",
			"client_listener_off":     "settingsListenerOff",
			"device_revoked":          "revoked",
			"access_unavailable":      "inviteUnavailable",
			"relay_unavailable":       "inviteUnavailable",
			"choose_address":          "inviteChooseNetwork",
			"choose_relay":            "inviteChooseRelay",
			"qr_too_large":            "inviteTooLarge",
			"pair_busy":               "inviteBusy",
			"client_address_unknown":  "settingsAddressRequired",
			"bad_client_address":      "settingsAddressRequired",
			"bad_network":             "settingsAddressRequired",
			"client_bind_failed":      "prefBindFailed",
		},
	}
	if strings.HasPrefix(path, "/api/github/") {
		maps.Copy(options.ErrorCodes, incoming.GitHubErrors())
	}
	if strings.HasPrefix(path, speechInstallPath+"/") {
		options.ErrorCodes["speech_install_unavailable"] = "prefSpeechBusy"
	}
	if path == quotaLoginPath {
		options.ErrorCodes["unavailable"] = "prefQuotaUnavailable"
		options.ErrorCodes["unsupported"] = "prefQuotaUnavailable"
	}
	installation := strings.HasPrefix(path, "/api/providers/") &&
		(strings.HasSuffix(path, "/prepare") || strings.HasSuffix(path, "/start"))
	if installation {
		// Только проверка обновления допускает ответ без плана и без запуска.
		if strings.HasSuffix(path, "/update/prepare") {
			options.ErrorCodes["distribution_current"] = "prefAgentCurrent"
		}
		for code, label := range installationErrors {
			options.ErrorCodes[code] = label
		}
	}
	credentials := strings.HasPrefix(path, "/api/providers/") && strings.HasSuffix(path, "/credentials")
	if credentials {
		for _, code := range []string{"credentials_invalid", "credential_unknown", "credential_empty",
			"credential_option_unknown", "no_credentials", "profile_access_required"} {
			options.ErrorCodes[code] = "prefCredentialInvalid"
		}
		for _, code := range []string{"env_file_unsupported", "env_file_not_regular",
			"env_file_too_large", "env_file_conflict", "env_file_unconfigured"} {
			options.ErrorCodes[code] = "prefCredentialWriteFailed"
		}
	}

	if strings.HasPrefix(path, storagePath) {
		options.ErrorCodes["invalid-limits"] = "prefStorageInvalid"
		options.ErrorCodes["stale-limits"] = "settingsConflict"
		options.ErrorCodes["budget-unavailable"] = "prefStorageUnreadable"
		options.ErrorCodes["busy"] = "prefStorageBusy"
		options.ErrorCodes["stale-preview"] = "prefStoragePreviewLost"
		options.ErrorCodes["changed"] = "prefStorageChanged"
		options.ErrorCodes["too-many-folders"] = "prefStorageTooMany"
		options.ErrorCodes["not-found"] = "prefStoragePreviewLost"
	}

	raw, reason := transport.Exchange(ctx, port, method, path, data, options)
	// У старого сервера маршрут может отсутствовать и не иметь машинного кода.
	// Только явный expired_token означает истечение ссылки на вход.
	if path == quotaLoginPath && reason == "expired" {
		reason = "prefQuotaUnavailable"
	}
	if installation && reason == "expired" {
		reason = "prefAgentInstallUnavailable"
	}
	if credentials && reason == "expired" {
		reason = "prefCredentialWriteFailed"
	}
	if path == storagePath+"/settings" && reason == "expired" {
		reason = "prefStorageUnavailable"
	}

	return raw, reason
}

// Если транспорт не получил достоверный отказ, сначала потребуется новое чтение.
// Ответ с ошибкой сервера не переносит его произвольный текст в интерфейс.
func mutationError(reason string) Reply {
	return Reply{
		Error:   reason,
		Unknown: reason == "offline" || reason == "invalid" || reason == "oversized",
	}
}

// Отделяем явный автономный пример от соединений. Все команды разрешены
// только для известных ресурсов. Сетевой сбой не переключает источник данных.
func Handle(ctx context.Context, port int, q Query) Reply {
	if q.ID != "" && !identifier.MatchString(q.ID) {
		return failure("invalid")
	}

	if q.Resource == "phonePairing" {
		return phonePairing(ctx, port, q)
	}
	if q.Kind == "action" {
		return action(ctx, port, q)
	}
	if q.Kind != "read" && q.Kind != "write" {
		return failure("invalid")
	}

	if q.Kind == "write" && len(q.Patch) == 0 {
		return failure("invalid")
	}
	if port == 0 {
		return example(q)
	}

	switch q.Resource {
	case "storage":
		return storageSettings(ctx, port, q)
	case "speechInstallation":
		return speechInstallation(ctx, port, q)
	case "storageSummary":
		if q.Kind == "read" {
			return readStorageSummary(ctx, port)
		}
	case "github", "telegram":
		if q.Kind == "read" {
			return readChannel(ctx, port, q.Resource)
		}
	case "packages":
		if q.Kind == "read" {
			return packages(ctx, port, q)
		}
	case "trackers":
		return trackers(ctx, port, q)
	case "direct":
		return direct(ctx, port, q)
	case "plugins":
		return plugins(ctx, port, q)
	case "pluginIcon":
		if q.Kind == "read" {
			return pluginIcon(ctx, port, q.ID, q.Target)
		}
	case "providers":
		return providers(ctx, port, q)
	case "installation", "access", "mcp", "devices", "version", "processes", "market":
		if q.Kind == "read" {
			return details(ctx, port, q)
		}
	default:
		if spec, ok := resources[q.Resource]; ok {
			return edit(ctx, port, q, spec)
		}
	}
	return failure("invalid")
}

type resource struct {
	path   string
	method string
	decode func([]byte) Reply
	encode func(fields, fields) fields
	rules  map[string]rule
}

type rule func(any) bool

func boolean(value any) bool {
	_, ok := value.(bool)
	return ok
}

// JSON передаёт числа как float64. Целочисленные параметры проверяются
// без округления, чтобы дробный ввод не менял настройку незаметно.
func number(low, high int) rule {
	return func(value any) bool {
		n, ok := value.(float64)
		return ok && n >= float64(low) && n <= float64(high) && n == float64(int(n))
	}
}

// Закрытый перечень вариантов одинаков для чтения и записи.
// Сравнение не приводит строки к числам или логическим значениям.
func oneOf(choices ...string) rule {
	return func(value any) bool {
		for _, name := range choices {
			if name == value {
				return true
			}
		}
		return false
	}
}

// Длина проверяется в символах. Нулевой байт запрещён до передачи
// значений между библиотекой клиента и серверным обработчиком.
func text(limit int) rule {
	return func(value any) bool {
		s, ok := value.(string)
		return ok && len([]rune(s)) <= limit && !strings.ContainsRune(s, 0)
	}
}

// Проверяем только известные ключи. Поле, которого нет в этой версии API,
// не должно внезапно попасть в POST со значением по умолчанию.
func validPatch(patch fields, rules map[string]rule) bool {
	for key, value := range patch {
		if check := rules[key]; check == nil || !check(value) {
			return false
		}
	}
	return true
}

// При повторе после неопределённого результата сервер уже мог принять ввод.
// Такое поле считается подтверждённым, а чужая правка требует решения человека.
func compare(current, before, patch fields) (fields, bool) {
	pending := fields{}
	for key, value := range patch {
		old, seen := before[key]
		live, exists := current[key]
		if !seen || !exists {
			return nil, false
		}
		if reflect.DeepEqual(live, value) {
			continue
		}
		if !reflect.DeepEqual(old, live) {
			return nil, false
		}
		pending[key] = value
	}
	return pending, true
}

func merged(before, patch fields) fields {
	result := maps.Clone(before)
	maps.Copy(result, patch)
	return result
}

// У ресурсов без серверной ревизии сверяем изменённые поля перед записью.
// Незатронутые поля составных объектов дополняются из свежего ответа.
func edit(ctx context.Context, port int, q Query, spec resource) Reply {
	if !validPatch(q.Patch, spec.rules) {
		return failure("invalid")
	}
	raw, reason := exchange(ctx, port, "GET", spec.path, nil)
	if reason != "" {
		return failure(reason)
	}
	page := spec.decode(raw)
	if page.Error != "" || q.Kind == "read" {
		return page
	}

	if q.Resource == "speech" && !validSpeechChoice(page, q.Patch) {
		return failure("invalid")
	}

	patch, ok := compare(page.Values, q.Before, q.Patch)
	if !ok {
		page.Error = "settingsConflict"
		return page
	}
	if len(patch) == 0 {
		return page
	}

	body, path := patch, spec.path
	if spec.encode != nil {
		body = spec.encode(page.Values, patch)
	}
	if q.Resource == "autostart" {
		path += "/autostart"
	}

	raw, reason = exchange(ctx, port, spec.method, path, body)
	if reason != "" {
		return mutationError(reason)
	}
	result := spec.decode(raw)
	if result.Error != "" {
		return mutationError(result.Error)
	}
	if missing, ok := compare(result.Values, q.Before, q.Patch); !ok || len(missing) > 0 {
		result.Error = "settingsNotSaved"
	}
	return result
}
