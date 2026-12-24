package connection

import (
	"bytes"
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"

	"grigdesk.local/tools/client/core/platform/transport"
)

// Общие векторы охватывают один и оба маршрута, порты, имена и длины
// учётных данных. Ошибки не должны выводить приглашение даже при падении теста.
func TestInvitationVectors(t *testing.T) {
	data, err := os.ReadFile("../../../../tests/fixtures/phone-pairing-vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var vectors struct {
		Valid []struct {
			Name, Text string
			Payload    transport.Invitation
		}
		Invalid []struct{ Name, Text string }
	}
	if json.Unmarshal(data, &vectors) != nil || len(vectors.Valid) < 3 || len(vectors.Invalid) < 30 {
		t.Fatal("Общие векторы v2 не найдены")
	}
	for _, v := range vectors.Valid {
		got, failure := decodePairing(v.Text)
		if failure != "" || got.server != v.Payload.Primary(v.Payload.Server.Fp) ||
			got.code != v.Payload.Pair.Code || got.expires.UnixMilli() != v.Payload.Pair.Exp ||
			got.routes == nil || len(got.routes.Direct) != len(v.Payload.Direct) {
			t.Error(v.Name, failure)
		}
	}
	for _, v := range vectors.Invalid {
		if _, failure := decodePairing(v.Text); failure != "invalidPairing" {
			t.Error(v.Name, failure)
		}
	}
}

// У каждого тестового устройства отдельное хранилище в памяти.
// Перезапуск сохраняет ключ только при явной передаче той же связки.
func routedClient(t *testing.T) *manager {
	t.Helper()
	m := testManager(t)
	var value string
	m.vault = func(key string) (string, bool) {
		if key != "" {
			value = key
		}
		return value, true
	}
	m.load()
	return m
}

// Вторая машина и изменённый адрес не могут использовать сохранённый
// маршрут. Не сохраняем одноразовый код даже внутри зашифрованных полей.
func TestStoredRoutes(t *testing.T) {
	client := routedClient(t)
	cert, reason := client.identity(true)
	if reason != "" {
		t.Fatal(reason)
	}
	routes := &transport.Routes{Direct: []transport.Address{}, Relay: &transport.Relay{
		Address: transport.Address{Host: "relay.example", Port: 443},
		ID:      "r0123456789abcdef", Name: "VPS", Pin: strings.Repeat("b", 64),
		Protocol: 2, Token: strings.Repeat("A", 43),
	}}
	item := profile{Server: routes.Primary(strings.Repeat("a", 64)), Name: "Дом"}
	if err := item.seal(cert, routes); err != nil {
		t.Fatal(err)
	}
	encoded, err := json.Marshal(item)
	if err != nil || bytes.Contains(encoded, []byte(routes.Relay.Token)) {
		t.Fatal("Токен виден в открытом профиле")
	}
	saved, err := item.routes(cert)
	if err != nil || saved.Relay == nil || *saved.Relay != *routes.Relay {
		t.Fatal("Маршрут не прочитан")
	}
	other, _ := routedClient(t).identity(true)
	if _, err := item.routes(other); err == nil {
		t.Error("Чужая личность открыла профиль")
	}
	item.Port++
	if _, err := item.routes(cert); err == nil {
		t.Error("Подмена адреса не замечена")
	}
	item.Port--
	item.Routes = strings.Repeat("Z", 8) + item.Routes[8:]
	if _, err := item.routes(cert); err == nil {
		t.Error("Подмена маршрута не замечена")
	}
}

// Срок QR ограничивает и уже открытое подтверждение. После истечения
// клиент не должен даже запросить ключ из связки.
func TestInvitationLifetime(t *testing.T) {
	m := testManager(t)
	m.load()
	invite := transport.Invitation{Version: 2}
	invite.Server.Name = "Дом"
	invite.Server.Fp = strings.Repeat("a", 64)
	invite.Direct = []transport.Address{{Host: "home.example", Port: 8145}}
	invite.Pair.Code = strings.Repeat("A", 32)
	invite.Pair.Exp = time.Now().Add(-time.Minute).UnixMilli()
	if _, failure := decodePairing(encodeInvite(t, invite)); failure != "pairExpired" {
		t.Fatal("Принято просроченное приглашение")
	}
	invite.Pair.Exp = time.Now().Add(time.Minute).UnixMilli()
	m.request(t.Context(), Query{Kind: "preview", Text: encodeInvite(t, invite)})
	if m.expires.UnixMilli() != invite.Pair.Exp {
		t.Fatal("Срок подтверждения длиннее срока кода")
	}
	m.expires = time.Now()
	if reply := m.request(t.Context(), Query{Kind: "pair"}); reply.Error != "pairExpired" {
		t.Fatal("Просроченная привязка отправлена")
	}
}
