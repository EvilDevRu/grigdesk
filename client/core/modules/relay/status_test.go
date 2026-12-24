//go:build linux && !android

package relay

import (
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"

	"grigdesk.local/tools/client/core/internal/testserver"
	"grigdesk.local/tools/client/core/platform/transport"
)

// В короткой форме достаточно одного поля. Имя пользователя чувствительно
// к регистру, для публичного маршрута нужен только нормализованный хост.
func TestShortAddress(t *testing.T) {
	q := setupQuery()
	q.SSH.User = ""
	q.SSH.Host = "  Alex@VPS.Example "
	in, reason := q.setup()
	if reason != "" || in.SSH.User != "Alex" || in.Public.Host != "vps.example" {
		t.Fatal("Пользователь потерян или попал в адрес для устройств")
	}
	q.SSH.Host = "192.0.2.10"
	in, reason = q.setup()
	if reason != "" || in.SSH.User != "root" {
		t.Fatal("Для адреса без пользователя нужен root")
	}
	for _, bad := range []string{"root:pass@vps", "ssh://root@vps", "@vps", "user@vps@other"} {
		q.SSH.Host = bad
		if _, reason := q.setup(); reason == "" {
			t.Error("Принят неоднозначный адрес")
		}
	}
}

// Проверяем, что обычное открытие меню только читает статус. Удаление
// затрагивает ровно один маршрут с проверенными пинами сервера и VPS.
func TestDisconnectBoundToServerAndRoute(t *testing.T) {
	q := Query{
		Kind: "disconnect", RelayID: relay,
		ServerFp: strings.Repeat("a", 64), RelayFp: strings.Repeat("b", 64),
		Public: transport.Address{Host: "vps.example", Port: 443},
	}
	var writes atomic.Int32
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "GET" && r.URL.Path == "/api/mobile/status" {
			item := link{ID: relay, Name: "VPS", Pin: q.RelayFp, Enabled: true, Address: q.Public}
			item.Link.State, item.Link.Compatibility = "online", "supported"
			other := item
			other.ID, other.Link.Compatibility = "r12345678", "unsupported"
			other.Host = "2001:db8::1"
			json.NewEncoder(w).Encode(map[string]any{
				"server": map[string]string{"fp": q.ServerFp},
				"relays": []link{item, other},
			})
			return
		}
		if r.Method != "DELETE" || r.URL.Path != "/api/mobile/relays/"+relay &&
			r.URL.Path != "/api/mobile/relays/r12345678" ||
			r.Header.Get("Origin") == "" {
			t.Error("Неожиданный запрос", r.Method, r.URL.Path)
		}
		if writes.Add(1) == 1 || r.URL.Path == "/api/mobile/relays/r12345678" {
			io.WriteString(w, "{\"ok\":true}")
		} else {
			io.WriteString(w, "{}")
		}
	})
	current := Handle(t.Context(), port, Query{Kind: "status"})
	if len(current.Relays) != 2 || !current.Relays[0].Available || current.Relays[1].Available {
		t.Fatal("Не проверена совместимость канала", current.Error)
	}
	for _, change := range []func(*Query){
		func(q *Query) {
			q.ServerFp = strings.Repeat("e", 64)
		},
		func(q *Query) {
			q.RelayFp = strings.Repeat("e", 64)
		},
		func(q *Query) {
			q.Public.Port++
		},
		func(q *Query) {
			q.RelayID = "r11111111"
		},
	} {
		stale := q
		change(&stale)
		if Handle(t.Context(), port, stale).Error != "relayChanged" || writes.Load() != 0 {
			t.Error("Выполнено отключение по устаревшему подтверждению")
		}
	}
	reply := Handle(t.Context(), port, q)
	if reply.Error != "" || len(reply.Relays) != 1 || reply.Relays[0].ID != "r12345678" {
		t.Fatal("Ошибка удаления маршрута", reply.Error)
	}
	if Handle(t.Context(), port, q).Error != "settingsUnknown" || writes.Load() != 2 {
		t.Fatal("Неподтверждённое удаление повторено или показано как успех")
	}
	q.RelayID, q.Public.Host = "r12345678", "2001:db8::1"
	reply = Handle(t.Context(), port, q)
	if reply.Error != "" || len(reply.Relays) != 1 || reply.Relays[0].ID != relay || writes.Load() != 3 {
		t.Fatal("Нельзя отключить прежний маршрут IPv6")
	}
}
