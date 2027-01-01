package telegram

import (
	"bytes"
	"context"
	"encoding/json"
	"regexp"

	"grigdesk.local/tools/client/core/incoming"
	"grigdesk.local/tools/client/core/platform/transport"
)

var botToken = regexp.MustCompile("^[0-9]{5,}:[a-zA-Z0-9_-]{20,}$")
var pultCode = regexp.MustCompile("^[0-9]{6}$")

var errors = map[string]string{
	"telegram_rules_stale":        "tgChanged",
	"telegram_account_changed":    "tgChanged",
	"telegram_already_configured": "tgChanged",
	"telegram_rules_invalid":      "tgInvalidRule",
	"telegram_not_connected":      "tgReadOnly",
	"telegram_bad_token":          "tgBadToken",
	"telegram_rejected":           "tgRefused",
	"pult_code_expired":           "tgCodeExpired",
	"pult_code_mismatch":          "tgWrongCode",
	"pult_not_private":            "tgPrivateHint",
	"pult_chat_unknown":           "tgPrivateHint",
	"bad_service_chat":            "tgPrivateHint",
	"tombstoned":                  "tgChanged",
}

// Допустимы только две операции с секретом. Неверный код или токен не
// превращается в запрос другого вида даже при ошибке в метаданных.
func Secret(ctx context.Context, port int, q Query, secret []byte) Page {
	if q.Kind != "connect" && q.Kind != "confirm" || len(secret) == 0 {
		return Page{Error: "invalid"}
	}
	return control(ctx, port, q, bytes.TrimSpace(secret))
}

// Включение приёма идёт через отдельную версию «Входящих». Проверка
// подключения и отключение бота по контракту принимают пустой объект.
func control(ctx context.Context, port int, q Query, secret []byte) Page {
	if port == 0 || q.BotID < 0 || q.BotID > maxID {
		return Page{Error: "invalid"}
	}
	if q.Kind == "connect" {
		if !botToken.Match(secret) {
			return Page{Error: "tgBadToken"}
		}
		return send(ctx, port, "POST", "connect", map[string]any{"token": string(secret)})
	}
	if q.BotID == 0 {
		return Page{Error: "invalid"}
	}
	body := map[string]any{"botId": q.BotID}
	switch q.Kind {
	case "recheck", "disconnect", "activate", "deactivate":
		if failure := checkBot(ctx, port, q.BotID); failure != "" {
			return Page{Error: failure}
		}
		if q.Kind == "activate" || q.Kind == "deactivate" {
			return Page{Error: incoming.Participate(ctx, port, "telegram", q.Kind, q.ActivationVersion)}
		}
		return send(ctx, port, "POST", q.Kind, map[string]any{})
	case "pult", "service-chat":
		if q.ChatID < 0 || q.ChatID > maxID || q.ChatID == 0 && q.Kind == "pult" {
			return Page{Error: "tgPrivateHint"}
		}
		body["chatId"] = nil
		if q.ChatID > 0 {
			body["chatId"] = q.ChatID
		}
		return send(ctx, port, "POST", q.Kind, body)
	case "confirm":
		if !pultCode.Match(secret) {
			return Page{Error: "tgWrongCode"}
		}
		body["code"] = string(secret)
		return send(ctx, port, "POST", "pult/confirm", body)
	case "disable":
		return send(ctx, port, "POST", "pult/disable", body)
	}
	return Page{Error: "invalid"}
}

// После потери ответа автоматически не повторяем ни одну запись. Форма
// перечитает актуальное состояние перед следующим действием человека.
func send(ctx context.Context, port int, method, path string, body map[string]any) Page {
	data, err := json.Marshal(body)
	if err != nil {
		return Page{Error: "invalid"}
	}
	defer clear(data)
	raw, failure := transport.Exchange(ctx, port, method, prefix+path, data, transport.Options{
		MIME:       "application/json",
		ErrorCodes: errors,
	})
	if failure != "" && failure != "invalid" && failure != "offline" && failure != "oversized" {
		return Page{Error: failure}
	}
	var reply struct {
		OK                bool
		PolicyFingerprint string
	}
	if failure != "" || json.Unmarshal(raw, &reply) != nil || !reply.OK ||
		method == "PUT" && !fingerprint.MatchString(reply.PolicyFingerprint) {
		return Page{Error: "tgUncertain"}
	}
	return Page{}
}
