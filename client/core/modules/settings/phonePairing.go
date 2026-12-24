package settings

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/draw"
	"image/png"
	"net/netip"
	"regexp"
	"slices"
	"strings"
)

const phoneEndpoint = "/api/devices/phone-pairing"

var phoneAttempt = regexp.MustCompile(`^[a-f0-9]{32}$`)
var phoneEnvelope = regexp.MustCompile(`^GRIGDESK:PHONE:2:[a-zA-Z0-9_-]+$`)

type phoneCode struct {
	RelayID string `json:"includedRelayId"`
	Text    string `json:"text"`
	Attempt string `json:"attemptId"`
	Expires int    `json:"expiresInMs"`
	QR      struct {
		Size int
		Rows []string
	} `json:"qr"`
}

// Показываем только проверенные точки, без SVG или ссылок из сетевого ответа.
// У всех версий QR сторона равна 17 + 4v. Вокруг оставляем четыре белых модуля.
func phoneImage(size int, rows []string) string {
	if size < 21 || size > 177 || size%4 != 1 || len(rows) != size {
		return ""
	}

	canvas := image.NewGray(image.Rect(0, 0, size+8, size+8))
	draw.Draw(canvas, canvas.Bounds(), image.White, image.Point{}, draw.Src)
	for y, row := range rows {
		if len(row) != size {
			return ""
		}
		for x, bit := range row {
			switch bit {
			case '1':
				canvas.Pix[canvas.PixOffset(x+4, y+4)] = 0
			case '0':
			default:
				return ""
			}
		}
	}

	var buffer bytes.Buffer
	if png.Encode(&buffer, canvas) != nil {
		return ""
	}
	return "data:image/png;base64," + base64.StdEncoding.EncodeToString(buffer.Bytes())
}

// Только первый ответ на явное действие содержит секреты. Опрос не возвращает
// саму строку и считает успехом лишь подтверждённый сервером вход устройства.
func phonePairing(ctx context.Context, port int, q Query) Reply {
	if port == 0 {
		return failure("settingsDemoOnly")
	}
	if q.Action != "" {
		return failure("invalid")
	}
	if q.Kind == "poll" && phoneAttempt.MatchString(q.ID) && len(q.Input) == 0 {
		return phoneProgress(ctx, port, q.ID)
	}
	if q.Kind != "action" || q.ID != "" {
		return failure("invalid")
	}

	body, reason := phoneSelection(ctx, port, q.Input)
	if reason != "" {
		return failure(reason)
	}

	raw, reason := exchange(ctx, port, "POST", phoneEndpoint, body)
	switch reason {
	case "inviteChooseNetwork", "inviteChooseRelay":
		return phoneChoices(ctx, port, reason)
	case "":
		return readPhoneCode(raw)
	default:
		return mutationError(reason)
	}
}

// Телефон разбирает содержимое конверта сам. Для окна достаточно формата,
// ограниченного срока и номера попытки, безопасного для подстановки в путь.
func readPhoneCode(raw []byte) Reply {
	var code phoneCode
	if json.Unmarshal(raw, &code) != nil || code.Expires < 1 || code.Expires > 600000 ||
		!phoneAttempt.MatchString(code.Attempt) || len(code.Text) > 4096 || !phoneEnvelope.MatchString(code.Text) {
		return mutationError("invalid")
	}
	picture := phoneImage(code.QR.Size, code.QR.Rows)
	if picture == "" {
		return mutationError("invalid")
	}
	return Reply{
		Info: fields{
			"text":            code.Text,
			"attemptId":       code.Attempt,
			"expiresInMs":     code.Expires,
			"includedRelayId": code.RelayID,
			"image":           picture,
		},
	}
}

// Связь между попыткой и устройством устанавливает сервер. Список устройств
// не даёт такого доказательства при двух одновременных привязках.
func phoneProgress(ctx context.Context, port int, attemptID string) Reply {
	raw, reason := exchange(ctx, port, "GET", phoneEndpoint+"/"+attemptID, nil)
	if reason != "" {
		return failure(reason)
	}

	var result struct {
		Status string
		Device device
	}
	if json.Unmarshal(raw, &result) != nil {
		return failure("invalid")
	}
	switch result.Status {
	case "pending", "expired":
	case "connected":
		if result.Device.ID == "" || strings.TrimSpace(result.Device.Name) == "" {
			return failure("invalid")
		}
	default:
		return failure("invalid")
	}
	return Reply{Info: fields{"status": result.Status}}
}

type phoneRoute struct {
	ID     string `json:"id"`
	Label  string `json:"label"`
	direct address
}

type phoneRoutes struct {
	networks []phoneRoute
	relays   []phoneRoute
}

// Настроенные маршруты выбирает сервер. Уточнение нужно только при его
// явном отказе выбрать одну сеть или один совместимый ретранслятор.
func readPhoneRoutes(ctx context.Context, port int) (phoneRoutes, string) {
	var routes phoneRoutes
	raw, reason := exchange(ctx, port, "GET", "/api/devices/access", nil)
	if reason != "" {
		return routes, reason
	}

	var state struct {
		networkState
		Relays []struct {
			ID            string
			Name          string
			PhoneEligible bool
		}
	}
	if json.Unmarshal(raw, &state) != nil {
		return routes, "invalid"
	}

	for _, relay := range state.Relays {
		if relay.PhoneEligible && identifier.MatchString(relay.ID) && relay.Name != "" {
			routes.relays = append(routes.relays, phoneRoute{
				ID:    relay.ID,
				Label: relay.Name,
			})
		}
	}
	if state.Direct.State != "online" {
		return routes, ""
	}

	for _, binding := range state.Direct.Addresses {
		if binding.Host != "0.0.0.0" || binding.Port < 1 || binding.Port > 65535 {
			continue
		}
		for _, iface := range state.Networks {
			ip, err := netip.ParseAddr(iface.Host)
			if err != nil || !ip.Is4() || ip.IsLoopback() || ip.As4()[0] == 0 || ip.As4()[0] >= 224 {
				continue
			}

			id := fmt.Sprintf("%s:%d", iface.Host, binding.Port)
			routes.networks = append(routes.networks, phoneRoute{
				ID:    id,
				Label: iface.Name + " · " + id,
				direct: address{
					Host: iface.Host,
					Port: binding.Port,
				},
			})
		}
	}
	return routes, ""
}

// Показываем человеку ровно тот выбор, который запросила машина.
// При смене доступных сетей возвращаем объяснение без повторного выпуска.
func phoneChoices(ctx context.Context, port int, reason string) Reply {
	routes, err := readPhoneRoutes(ctx, port)
	if err != "" {
		return failure(err)
	}
	key, items := "network", routes.networks
	if reason == "inviteChooseRelay" {
		key, items = "relay", routes.relays
	}
	if len(items) == 0 {
		return failure("inviteUnavailable")
	}
	return Reply{
		Info:  fields{"select": key},
		Items: items,
	}
}

// В обычном случае достаточно пустого тела. При ручном выборе передаём
// только актуальные значения сервера. Настройки входа при этом не меняются.
func phoneSelection(ctx context.Context, port int, input map[string]string) (fields, string) {
	body := fields{}
	if len(input) == 0 {
		return body, ""
	}
	for kind, id := range input {
		if (kind != "network" && kind != "relay") || id == "" {
			return nil, "invalid"
		}
	}

	routes, reason := readPhoneRoutes(ctx, port)
	if reason != "" {
		return nil, reason
	}

	for kind, id := range input {
		selected := func(r phoneRoute) bool {
			return r.ID == id
		}

		switch kind {
		case "network":
			i := slices.IndexFunc(routes.networks, selected)
			if i < 0 {
				return nil, "inviteUnavailable"
			}
			body["direct"] = []address{routes.networks[i].direct}
		case "relay":
			if !slices.ContainsFunc(routes.relays, selected) {
				return nil, "inviteUnavailable"
			}
			body["relayId"] = id
			// В мастере VPS не выбираем случайную сеть при нескольких
			// интерфейсах. Единственный прямой маршрут сервер добавит сам.
			if input["network"] == "" && len(routes.networks) > 1 {
				body["direct"] = []address{}
			}
		}
	}

	return body, ""
}
