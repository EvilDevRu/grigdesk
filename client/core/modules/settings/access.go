package settings

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"net/url"
	"strings"
)

type loginField struct {
	ID       string `json:"id"`
	Label    string `json:"label"`
	LabelKey string `json:"labelKey,omitempty"`
	Kind     string `json:"kind"`
}

type method struct {
	loginField
	Fields        []loginField `json:"fields"`
	Isolated      bool         `json:"isolated"`
	Limitation    string       `json:"limitation"`
	LimitationKey string       `json:"limitationKey,omitempty"`
}

type profile struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Method   string `json:"methodId"`
	State    string `json:"authState"`
	Revision int64  `json:"revision"`
}

type accessList struct {
	Revision int64     `json:"revision"`
	Active   string    `json:"activeProfileId"`
	Switch   bool      `json:"switchAllowed"`
	Profiles []profile `json:"profiles"`
	Methods  []method  `json:"methods"`
}

type attempt struct {
	ID       string `json:"id"`
	Method   string `json:"methodId"`
	Revision int64  `json:"revision"`
	State    string `json:"state"`
	Step     struct {
		ID      string       `json:"id"`
		Kind    string       `json:"kind"`
		Message string       `json:"message"`
		Reason  string       `json:"reason"`
		Fields  []loginField `json:"fields"`
		URL     string       `json:"url"`
		Code    string       `json:"code"`
	} `json:"step"`
}

func operationID() string {
	var data [16]byte
	rand.Read(data[:])
	return hex.EncodeToString(data[:])
}

// Разделяем изменения профиля и этапы входа. Сервер сверяет ревизию
// списка при активации, для остальных действий — ревизию профиля или шага.
func accessRequest(q Query) (string, string, fields) {
	if q.ID == "" || q.Target != "" && !identifier.MatchString(q.Target) || q.Revision < 0 {
		return "", "", nil
	}
	body := fields{"operationId": operationID(), "expectedRevision": q.Revision}
	path := "/api/providers/" + q.ID + "/access-profiles"
	name := strings.TrimSpace(q.Input["name"])
	if q.Action == "begin" && name != "" && text(120)(name) && identifier.MatchString(q.Input["methodId"]) {
		body["methodId"] = q.Input["methodId"]
		body["name"] = name
		if q.Target != "" {
			body["profileId"] = q.Target
		} else {
			delete(body, "expectedRevision")
		}
		return "POST", path + "/attempts", body
	}

	if q.Target == "" {
		return "", "", nil
	}
	endpoint := path + "/attempts/" + q.Target
	switch q.Action {
	case "resolve":
		if pattern("^[0-9a-f]{32}$")(q.Target) {
			return "GET", path + "/operations/" + q.Target, nil
		}
	case "activate":
		return "POST", path + "/" + q.Target + "/activate", body
	case "rename":
		if name != "" && text(120)(name) {
			body["name"] = name
			return "PATCH", path + "/" + q.Target, body
		}
	case "delete":
		return "DELETE", path + "/" + q.Target, body
	case "poll":
		return "GET", endpoint, nil
	case "cancel":
		return "POST", endpoint + "/cancel", body
	case "submit":
		if identifier.MatchString(q.Step) && len(q.Input) > 0 && len(q.Input) <= 16 {
			for key, value := range q.Input {
				if !identifier.MatchString(key) || !text(4096)(value) {
					return "", "", nil
				}
			}
			body["input"] = q.Input
			return "POST", endpoint + "/steps/" + q.Step, body
		}
	}
	return "", "", nil
}

// Секреты вводятся в текущем шаге и никогда не возвращаются вместе с ответом.
// Ссылку на вход открывает только человек, URL приложения или файла не допускается.
func accessAction(ctx context.Context, port int, q Query) Reply {
	verb, path, body := accessRequest(q)
	if path == "" {
		return failure("invalid")
	}
	raw, reason := exchange(ctx, port, verb, path, body)
	if reason != "" {
		if verb == "GET" {
			return failure(reason)
		}
		return accessFailure(body, reason)
	}
	if q.Action == "resolve" {
		return outcome(ctx, port, q.ID, raw)
	}

	if oneOf("activate", "delete", "rename")(q.Action) {
		var result struct{ State string }
		if json.Unmarshal(raw, &result) != nil || result.State != "completed" {
			return accessFailure(body, "invalid")
		}
		return Reply{}
	}
	var dto attempt
	if json.Unmarshal(raw, &dto) != nil || !identifier.MatchString(dto.ID) ||
		q.Action != "begin" && dto.ID != q.Target || dto.State == "" || dto.Step.Kind == "" {
		return accessFailure(body, "invalid")
	}

	link, err := url.Parse(dto.Step.URL)
	if err != nil || link.Scheme != "https" || link.Hostname() == "" || link.User != nil {
		dto.Step.URL = ""
	}
	return Reply{Info: dto}
}

// Для неизвестного исхода достаточно публичного номера операции. При
// восстановлении не требуется ни секрет, ни повтор команды изменения.
func accessFailure(body fields, reason string) Reply {
	if body == nil {
		return failure(reason)
	}
	reply := mutationError(reason)
	if reply.Unknown {
		reply.Operation, _ = body["operationId"].(string)
	}
	return reply
}

// Операция изменения списка завершена только по положительному ответу.
// Вход требует ещё одного чтения текущего шага, без повторного ввода.
func outcome(ctx context.Context, port int, id string, raw []byte) Reply {
	var operation struct{ State, AttemptID, ProfileID string }
	if json.Unmarshal(raw, &operation) != nil || operation.State != "completed" {
		return failure("settingsUnknown")
	}
	if operation.AttemptID != "" {
		return accessAction(ctx, port, Query{ID: id, Action: "poll", Target: operation.AttemptID})
	}
	if operation.ProfileID == "" {
		return failure("settingsUnknown")
	}
	return Reply{}
}

// Отзыв направляется конкретному устройству и требует подтверждения человека.
// Одноразовую привязку возвращаем только разовому диалогу, без общих снимков.
func deviceAction(ctx context.Context, port int, q Query) Reply {
	name := strings.TrimSpace(q.Input["name"])
	if q.Action == "pair" && name != "" && text(40)(name) {
		body := fields{"name": name}
		if address := strings.TrimSpace(q.Input["address"]); address != "" {
			body["address"] = address
		}
		raw, reason := exchange(ctx, port, "POST", "/api/devices/pairing", body)
		if reason != "" {
			return mutationError(reason)
		}
		var result struct {
			Text      string `json:"text"`
			ExpiresIn int    `json:"expiresInMs"`
		}
		if json.Unmarshal(raw, &result) != nil || !strings.HasPrefix(result.Text, "GRIGDESK:PAIR:1:") ||
			len(result.Text) > 1024 || result.ExpiresIn < 1 {
			return mutationError("invalid")
		}
		return Reply{Info: result}
	}
	if !identifier.MatchString(q.Target) || q.Action != "revoke" {
		return failure("invalid")
	}
	raw, reason := exchange(ctx, port, "POST", "/api/devices/"+q.Target+"/revoke", fields{})
	if reason != "" {
		return mutationError(reason)
	}
	var ack struct{ OK bool }
	if json.Unmarshal(raw, &ack) != nil || !ack.OK {
		return mutationError("invalid")
	}
	return Reply{}
}
