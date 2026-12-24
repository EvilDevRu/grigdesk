//go:build linux && !android

package settings

import (
	"bytes"
	"crypto/sha256"
	"crypto/tls"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"image/png"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"grigdesk.local/tools/client/core/platform/transport"
)

const phonePath = "/api/devices/phone-pairing"
const testAttempt = "0123456789abcdef0123456789abcdef"

func phoneFixture() string {
	return `{"text":"GRIGDESK:PHONE:2:YWJjZA","attemptId":"` + testAttempt + `","expiresInMs":600000,
        "svg":"HIDDEN","qr":{"size":21,"rows":[` +
		strings.Repeat(`"100000000000000000001",`, 20) + `"111111111111111111111"]}}`
}

// Матрица содержит только точки. Сравниваем границы рисунка и белые поля,
// чтобы браузерный SVG не попал в Qt даже при корректной остальной части ответа.
func TestPhonePairing(t *testing.T) {
	issue := Query{
		Kind:     "action",
		Resource: "phonePairing",
	}
	reply := run(t, issue, send("POST", phonePath, "{}", phoneFixture()))
	expect(t, reply, "")

	var result struct {
		Text        string
		AttemptID   string
		ExpiresInMs int
		Image       string
	}
	raw, err := json.Marshal(reply.Info)
	if err != nil || json.Unmarshal(raw, &result) != nil || result.AttemptID != testAttempt ||
		result.Text != "GRIGDESK:PHONE:2:YWJjZA" || result.ExpiresInMs != 600000 {
		t.Fatal("Неполный ответ выдачи кода")
	}
	picture, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(result.Image, "data:image/png;base64,"))
	if err != nil {
		t.Fatal(err)
	}
	image, err := png.Decode(bytes.NewReader(picture))
	if err != nil || image.Bounds().Dx() != 29 || image.Bounds().Dy() != 29 {
		t.Fatal("Неверная ширина матрицы с полями")
	}
	for y := range 29 {
		for x := range 29 {
			black := (x == 4 || x == 24 || y == 24) && x >= 4 && y >= 4 && x <= 24 && y <= 24
			value, _, _, _ := image.At(x, y).RGBA()
			if black != (value == 0) {
				t.Fatalf("Смещена точка %d, %d", x, y)
			}
		}
	}
}

// При недостоверной выдаче нельзя использовать строку или повторять POST.
// Опрос разрешён только по номеру попытки и не передаёт неизвестные поля.
func TestPhonePairingValidation(t *testing.T) {
	issue := Query{
		Kind:     "action",
		Resource: "phonePairing",
	}
	expect(t, Handle(t.Context(), 0, issue), "settingsDemoOnly")
	bad := issue
	bad.Action = "pair"
	expect(t, run(t, bad), "invalid")
	bad = issue
	bad.Input = map[string]string{"host": "192.0.2.1"}
	expect(t, run(t, bad), "invalid")

	for old, replacement := range map[string]string{
		testAttempt:             "../other",
		"PHONE:2":               "PAIR:1",
		"600000":                "600001",
		"21,":                   "200,",
		"10000000":              "100X0000",
		"111111111111111111111": "11",
	} {
		malformed := strings.Replace(phoneFixture(), old, replacement, 1)
		result := run(t, issue, send("POST", phonePath, "{}", malformed))
		expect(t, result, "invalid")
		if result.Info != nil {
			t.Fatal("В ответе сохранились данные привязки")
		}
	}

	poll := Query{
		Kind:     "poll",
		Resource: "phonePairing",
		ID:       "../other",
	}
	expect(t, run(t, poll), "invalid")
	poll.ID = testAttempt
	path := phonePath + "/" + testAttempt
	for _, status := range []string{"pending", "expired"} {
		result := run(t, poll, get(path, `{"status":"`+status+`","text":"HIDDEN"}`))
		expect(t, result, "")
		if result.Info.(fields)["status"] != status {
			t.Fatal("Нет состояния проверки")
		}
	}
	for _, bad := range []string{`{"status":"unknown"}`, `{"status":"connected"}`} {
		expect(t, run(t, poll, get(path, bad)), "invalid")
	}
	denied := get(path, `{"error":"device_revoked","message":"HIDDEN"}`)
	denied.status = http.StatusForbidden
	expect(t, run(t, poll, denied), "revoked")
}

// Обе неоднозначности решаем по снимку машины. Клиент может указать лишь
// адрес её интерфейса и один из подготовленных сервером ретрансляторов.
func TestPhoneRouteSelection(t *testing.T) {
	const access = "/api/devices/access"
	const routes = `{"direct":{"state":"online","addresses":[{"host":"0.0.0.0","port":8145}]},
        "networks":[{"name":"wifi","host":"192.0.2.3"},{"name":"lan","host":"192.0.2.4"}],
        "relays":[{"id":"one","name":"One","phoneEligible":true,"token":"HIDDEN"},
            {"id":"two","name":"Two","phoneEligible":true},
            {"id":"no","name":"HIDDEN","phoneEligible":false}]}`
	const direct = `"direct":[{"host":"192.0.2.4","port":8145}]`
	issue := Query{
		Kind:     "action",
		Resource: "phonePairing",
	}
	deny := send("POST", phonePath, "{}", `{"error":"choose_address"}`)
	deny.status = 409
	choose := run(t, issue, deny, get(access, routes))
	expect(t, choose, "")
	if choose.Info.(fields)["select"] != "network" {
		t.Fatal("Нет выбора сети")
	}
	if rows := choose.Items.([]phoneRoute); len(rows) != 2 || rows[1].ID != "192.0.2.4:8145" {
		t.Fatal("Неверный список адресов сети")
	}

	issue.Input = map[string]string{"network": "192.0.2.4:8145"}
	deny.body = "{" + direct + "}"
	deny.response = `{"error":"choose_relay"}`
	choose = run(t, issue, get(access, routes), deny, get(access, routes))
	expect(t, choose, "")
	if choose.Info.(fields)["select"] != "relay" {
		t.Fatal("Нет выбора ретранслятора")
	}
	if rows := choose.Items.([]phoneRoute); len(rows) != 2 || rows[1].Label != "Two" {
		t.Fatal("Неверный список ретрансляторов")
	}

	issue.Input["relay"] = "two"
	payload := "{" + direct + `,"relayId":"two"}`
	expect(t, run(t, issue, get(access, routes), send("POST", phonePath, payload, phoneFixture())), "")
	issue.Input["relay"] = "no"
	expect(t, run(t, issue, get(access, routes)), "inviteUnavailable")
	issue.Input = map[string]string{"relay": "two"}
	onlyRelay := `{"direct":[],"relayId":"two"}`
	issued := strings.Replace(phoneFixture(), "{", `{"includedRelayId":"two",`, 1)
	reply := run(t, issue, get(access, routes), send("POST", phonePath, onlyRelay, issued))
	expect(t, reply, "")
	if reply.Info.(fields)["includedRelayId"] != "two" {
		t.Fatal("Потерян выбранный маршрут, когда у сервера несколько сетей")
	}
	issue.Input = map[string]string{"network": "192.0.2.5:8145"}
	expect(t, run(t, issue, get(access, routes)), "inviteUnavailable")

	deny.body = "{}"
	deny.response = `{"error":"access_unavailable","message":"HIDDEN"}`
	issue.Input = nil
	expect(t, run(t, issue, deny), "inviteUnavailable")
	deny.response = `{"error":"choose_address"}`
	invalid := strings.ReplaceAll(routes, "192.0.2.", "127.0.0.")
	expect(t, run(t, issue, deny, get(access, invalid)), "inviteUnavailable")
	deny.response = `{"error":"qr_too_large"}`
	deny.status = http.StatusBadRequest
	expect(t, run(t, issue, deny), "inviteTooLarge")
	deny.response = `{"error":"pair_busy"}`
	deny.status = http.StatusTooManyRequests
	expect(t, run(t, issue, deny), "inviteBusy")
}

// Для удалённой сессии проверяем действительный запрос с клиентским сертификатом.
// После снятия выбора старый номер профиля не открывает даже чтение статуса.
func TestRemoteDeviceInvitations(t *testing.T) {
	srv := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.TLS == nil || len(r.TLS.PeerCertificates) == 0 || r.Header.Get("Cookie") != "" ||
			r.Header.Get("X-GrigDesk-Window-Key") != "" {
			t.Error("Неверная сессия устройства")
			w.WriteHeader(http.StatusForbidden)
			return
		}
		w.Header().Set("X-GrigDesk-Api", "0.1")
		switch r.Method + " " + r.URL.Path {
		case "POST " + phonePath:
			fmt.Fprint(w, phoneFixture())
		case "GET " + phonePath + "/" + testAttempt:
			fmt.Fprint(w, `{"status":"connected","device":{"id":"a","name":"Phone","pin":"HIDDEN"}}`)
		case "POST /api/devices/pairing":
			fmt.Fprint(w, `{"text":"GRIGDESK:PAIR:1:demo","expiresInMs":600000}`)
		default:
			t.Error("Неожиданный запрос", r.URL)
		}
	}))
	srv.TLS = &tls.Config{
		ClientAuth: tls.RequireAnyClientCert,
		MinVersion: tls.VersionTLS13,
	}
	srv.StartTLS()
	defer srv.Close()

	const machine = -8
	sum := sha256.Sum256(srv.Certificate().Raw)
	target := transport.Server{
		Host: "127.0.0.1",
		Port: srv.Listener.Addr().(*net.TCPAddr).Port,
		Pin:  hex.EncodeToString(sum[:]),
	}
	transport.Select(transport.NewRemote(machine, target, srv.TLS.Certificates[0]))
	defer transport.Select(nil)

	issue := Query{
		Kind:     "action",
		Resource: "phonePairing",
	}
	expect(t, Handle(t.Context(), machine, issue), "")
	poll := Query{
		Kind:     "poll",
		Resource: "phonePairing",
		ID:       testAttempt,
	}
	reply := Handle(t.Context(), machine, poll)
	expect(t, reply, "")
	if reply.Info.(fields)["status"] != "connected" {
		t.Fatal("Не подтверждён вход телефона")
	}
	pc := Query{
		Kind:     "action",
		Resource: "devices",
		Action:   "pair",
		Input: map[string]string{
			"name":    "Laptop",
			"address": "192.0.2.4:8145",
		},
	}
	expect(t, Handle(t.Context(), machine, pc), "")
	transport.Select(nil)
	expect(t, Handle(t.Context(), machine, poll), "invalid")
}
