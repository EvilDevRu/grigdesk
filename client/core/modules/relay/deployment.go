package relay

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"strings"
	"time"
	"unicode/utf8"

	"grigdesk.local/tools/client/core/platform/transport"
)

const deployments = "/api/mobile/deployments"

var errorsByCode = map[string]string{
	"revision_conflict":         "relayChanged",
	"deployment_state":          "relayChanged",
	"host_key_conflict":         "relayKeyExpired",
	"server_changed":            "relayNoServer",
	"deployment_busy":           "relayBusy",
	"deployment_unavailable":    "relayUnavailable",
	"deployment_not_found":      "relayNotFound",
	"preview_expired":           "relayReviewExpired",
	"secure_transport_required": "relaySecure",
	"bad_credentials":           "relayBadCredentials",
	"bad_deployment_input":      "relayBadAddress",
	"ssh_probe_failed":          "relayProbeFailed",
	"relay_unavailable":         "relayNotOnline",
	"relay_not_found":           "relayChanged",
	"session_required":          "access",
	"request_conflict":          "relayChanged",
}

// Долгая установка живёт на сервере. Только проверка адреса и отправка
// реквизитов могут занимать больше времени, чем чтение снимка.
func Timeout(q Query) time.Duration {
	if q.Kind == "probe" {
		return 45 * time.Second
	}
	return 15 * time.Second
}

// Обычные команды передают только параметры задания и подтверждения.
// Сообщения сервера могут содержать лишние данные, наружу отдаём код.
func post(ctx context.Context, port int, path string, payload any) ([]byte, string) {
	body, err := json.Marshal(payload)
	if err != nil {
		return nil, "invalid"
	}
	return transport.Exchange(ctx, port, "POST", path, body, transport.Options{
		MIME: "application/json", ErrorCodes: errorsByCode, MapServerErrors: true,
	})
}

// Handle собирает пути только из проверенных идентификаторов. Отдельный
// канал передачи секрета недоступен через обычную очередь запросов.
func Handle(ctx context.Context, port int, q Query) Reply {
	if port == 0 {
		return Reply{Error: "settingsDemoOnly"}
	}
	switch q.Kind {
	case "status":
		return status(ctx, port)
	case "list":
		return dashboard(ctx, port)
	case "create":
		return create(ctx, port, q)
	case "disconnect":
		return disconnect(ctx, port, q)
	}
	if !jobID.MatchString(q.ID) {
		return Reply{Error: "invalid"}
	}
	path := deployments + "/" + q.ID
	if q.Kind == "get" {
		return readJob(ctx, port, q.ID)
	}
	if q.Revision < 1 {
		return Reply{Error: "invalid"}
	}
	payload := map[string]any{"revision": q.Revision}
	switch q.Kind {
	case "probe":
	case "host-key":
		if !jobID.MatchString(q.ChallengeID) ||
			q.Decision != "trust" && q.Decision != "reject" && q.Decision != "replace" {
			return Reply{Error: "invalid"}
		}
		payload["challengeId"], payload["decision"] = q.ChallengeID, q.Decision
	case "start":
		if !fpPattern.MatchString(q.Digest) {
			return Reply{Error: "invalid"}
		}
		payload["previewDigest"] = q.Digest
		fallthrough
	case "cancel", "retry", "check":
		payload["requestId"] = rand.Text()
	default:
		return Reply{Error: "invalid"}
	}
	data, failure := post(ctx, port, path+"/"+q.Kind, payload)
	return afterWrite(ctx, port, q.ID, data, failure)
}

// Для выдачи приглашения нужен свежий статус совместимого канала.
// Завершённая в прошлом установка сама по себе этого не гарантирует.
func status(ctx context.Context, port int) Reply {
	data, failure := transport.Get(ctx, port, "/api/mobile/status")
	if failure != "" {
		return Reply{Error: failure}
	}
	var status struct {
		Server struct{ Fp, Error string }
		Relays []link
	}
	if json.Unmarshal(data, &status) != nil || status.Server.Error != "" ||
		!fpPattern.MatchString(status.Server.Fp) || status.Relays == nil {
		return Reply{Error: "relayNoServer"}
	}
	out := Reply{ServerFp: status.Server.Fp}
	for _, item := range status.Relays {
		if !relayID.MatchString(item.ID) || !transport.ValidName(item.Name) || !fpPattern.MatchString(item.Pin) {
			continue
		}
		item.Host = strings.ToLower(item.Host)
		item.Available = item.Enabled && item.Valid() &&
			item.Link.State == "online" && item.Link.Compatibility == "supported"
		out.Relays = append(out.Relays, item)
	}
	return out
}

// Обычному меню достаточно статуса. Чтение журнала установок требуется
// лишь при открытии самого мастера после закрытия или смены машины.
func dashboard(ctx context.Context, port int) Reply {
	out := status(ctx, port)
	if out.Error != "" {
		return out
	}
	jobs, failure := listJobs(ctx, port, "")
	if failure != "" {
		out.Error = failure
		return out
	}
	out.Jobs = pendingJobs(jobs, out.ServerFp)
	return out
}

// Отключаем только показанный маршрут на том же сервере. Сертификаты
// устройств не отзываются, SSH на VPS для этой операции не требуется.
func disconnect(ctx context.Context, port int, q Query) Reply {
	// Ранее настроенный вручную IPv6 можно отключить, даже если
	// он не подходит для нового QR. Сверяем адрес целиком со статусом.
	if !relayID.MatchString(q.RelayID) || !fpPattern.MatchString(q.RelayFp) ||
		!fpPattern.MatchString(q.ServerFp) || !transport.ValidName(q.Public.Host) ||
		q.Public.Port < 1 || q.Public.Port > 65535 {
		return Reply{Error: "invalid"}
	}
	current := status(ctx, port)
	if current.Error != "" {
		return current
	}
	if current.ServerFp != q.ServerFp {
		return Reply{Error: "relayChanged"}
	}
	for i, item := range current.Relays {
		if item.ID != q.RelayID || item.Pin != q.RelayFp || item.Address != q.Public {
			continue
		}

		data, failure := transport.Exchange(ctx, port, "DELETE", "/api/mobile/relays/"+item.ID,
			[]byte("{}"), transport.Options{
				MIME: "application/json", ErrorCodes: errorsByCode, MapServerErrors: true,
			})
		var result struct{ OK bool }
		if uncertain(failure) || failure == "" && (json.Unmarshal(data, &result) != nil || !result.OK) {
			return Reply{Error: "settingsUnknown"}
		}
		if failure != "" {
			return Reply{Error: failure}
		}
		current.Relays = append(current.Relays[:i], current.Relays[i+1:]...)
		return current
	}
	return Reply{Error: "relayChanged"}
}

// Сервер добавляет задания в конец журнала. После смены порта не мешаем
// человеку старым отказом, но сохраняем все задания, где мог измениться VPS.
func pendingJobs(jobs []job, pin string) []job {
	type target struct {
		ssh        transport.Address
		publicHost string
	}
	var result []job
	seen := make(map[target]bool)
	for i := len(jobs) - 1; i >= 0; i-- {
		item := jobs[i]
		if item.ExpectedServerFp != pin || !item.valid() ||
			item.Error != nil && (item.Error.Code == "deployment_cancelled" ||
				item.Error.Code == "host_key_rejected") {
			continue
		}
		if item.Mode == "setup" {
			key := target{item.SSH.Address, item.Public.Host}
			if seen[key] && item.State == "failed" && item.RelayID == "" &&
				item.Error != nil && item.Error.Code == "relay_port_busy" {
				continue
			}
			seen[key] = true
		}
		if item.State != "ready" {
			result = append(result, item)
		}
	}
	return result
}

// Запрос без фильтра нужен мастеру, с requestId — восстановлению ответа
// после обрыва. Значение создаёт этот модуль и оно безопасно для URL.
func listJobs(ctx context.Context, port int, request string) ([]job, string) {
	path := deployments
	if request != "" {
		path += "?requestId=" + request
	}
	data, failure := transport.Exchange(ctx, port, "GET", path, nil,
		transport.Options{ErrorCodes: errorsByCode, MapServerErrors: true})
	if failure != "" {
		return nil, failure
	}
	var list struct{ Jobs []job }
	if json.Unmarshal(data, &list) != nil || list.Jobs == nil {
		return nil, "invalid"
	}
	for i := range list.Jobs {
		list.Jobs[i].checkProgress()
	}
	return list.Jobs, ""
}

// Потерянное подтверждение создания ищем по requestId. Новый запрос
// установки на основании одного лишь обрыва связи не отправляем.
func create(ctx context.Context, port int, q Query) Reply {
	in, failure := q.setup()
	if failure != "" {
		return Reply{Error: failure}
	}
	data, failure := post(ctx, port, deployments, in)
	if failure == "" {
		reply := decodeJob(data, "")
		if reply.Job != nil && reply.Job.input == in {
			return reply
		}
		failure = "invalid"
	}
	if uncertain(failure) {
		jobs, err := listJobs(ctx, port, in.RequestID)
		if err == "" && len(jobs) == 1 && jobs[0].valid() && jobs[0].input == in {
			return Reply{Job: &jobs[0]}
		}
		return Reply{Error: "settingsUnknown"}
	}
	return Reply{Error: failure}
}

// Данные перечня могли устареть, пока человек принимал решение.
// Перед продолжением заново проверяем идентификатор и формат задания.
func readJob(ctx context.Context, port int, id string) Reply {
	data, failure := transport.Exchange(ctx, port, "GET", deployments+"/"+id, nil,
		transport.Options{ErrorCodes: errorsByCode, MapServerErrors: true})
	if failure != "" {
		return Reply{Error: failure}
	}
	return decodeJob(data, id)
}

func uncertain(reason string) bool {
	return reason == "offline" || reason == "oversized" || reason == "invalid"
}

// После сбоя запрашиваем только публичный снимок. В частности, повторное
// чтение не содержит SSH-доступа и не запускает установку ещё раз.
func afterWrite(ctx context.Context, port int, id string, data []byte, failure string) Reply {
	if failure == "" {
		next := decodeJob(data, id)
		if next.Job != nil {
			return next
		}
		failure = "invalid"
	}
	if uncertain(failure) || failure == "relayChanged" || failure == "relayReviewExpired" ||
		failure == "relayProbeFailed" {
		current := readJob(ctx, port, id)
		if current.Job != nil {
			return current
		}
		if uncertain(failure) {
			failure = "settingsUnknown"
		}
	}
	return Reply{Error: failure}
}

// Credentials принимает разовый буфер из Qt. Для входа по файлу первый
// нулевой байт разделяет PEM и пароль ключа. Оба поля минуют очередь QML.
func Credentials(ctx context.Context, port int, q Query, secret []byte) Reply {
	defer clear(secret)
	if port == 0 || q.Kind != "credentials" || !jobID.MatchString(q.ID) ||
		q.Revision < 1 || len(secret) == 0 || !utf8.Valid(secret) {
		return Reply{Error: "relayBadCredentials"}
	}
	payload := map[string]any{"revision": q.Revision, "attemptId": rand.Text()}
	if q.UseKey {
		key, pass, ok := strings.Cut(string(secret), "\x00")
		if !ok || key == "" || strings.ContainsRune(pass, 0) {
			return Reply{Error: "relayBadCredentials"}
		}
		payload["privateKey"] = key
		if pass != "" {
			payload["passphrase"] = pass
		}
	} else {
		payload["password"] = string(secret)
	}
	body, err := json.Marshal(payload)
	defer clear(body)
	if err != nil || len(body) > 65536 {
		return Reply{Error: "relayBadCredentials"}
	}
	current := readJob(ctx, port, q.ID)
	if current.Job == nil {
		return current
	}
	j := current.Job
	if j.State != "awaiting_credentials" || j.Revision != q.Revision ||
		j.ExpectedServerFp != q.ServerFp || j.SSH != q.SSH || j.HostKey == nil ||
		j.HostKey.Fingerprint != q.Fingerprint {
		return Reply{Error: "relayChanged"}
	}
	data, failure := transport.Exchange(ctx, port, "POST", deployments+"/"+q.ID+"/credentials",
		body, transport.Options{MIME: "application/octet-stream", ErrorCodes: errorsByCode,
			MapServerErrors: true})
	return afterWrite(ctx, port, q.ID, data, failure)
}
