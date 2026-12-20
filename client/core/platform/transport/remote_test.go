package transport

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
)

// Одинаковый ответ сервера может означать разные действия для входа
// и привязки. Незнакомые ошибки не передаются в пользовательский текст.
func TestRemoteRefusal(t *testing.T) {
	for _, test := range []struct {
		code    string
		pairing bool
		want    string
	}{
		{"device_revoked", false, "revoked"},
		{"device_unknown", false, "unpaired"},
		{"unpaired", false, "unpaired"},
		{"connection_limit", false, "offline"},
		{"pair_locked", true, "pairLocked"},
		{"pair_locked", false, "access"},
		{"pair_code_invalid", true, "pairExpired"},
		{"pair_code_invalid", false, "access"},
		{"another_error", true, "access"},
	} {
		t.Run(test.code+"/"+strconv.FormatBool(test.pairing), func(t *testing.T) {
			body, err := json.Marshal(map[string]string{"error": test.code})
			if err != nil {
				t.Fatal(err)
			}
			response := &http.Response{Body: io.NopCloser(strings.NewReader(string(body)))}
			if got := remoteRefusal(response, test.pairing); got != test.want {
				t.Errorf("Получено %q, ожидается %q", got, test.want)
			}
		})
	}
}

// TLS проходит с ожидаемым сертификатом. Отдельно проверяем, что
// прикладное приветствие подтверждает имя продукта и тот же отпечаток.
func TestRemoteCheckIdentity(t *testing.T) {
	for _, field := range []string{"product", "fp"} {
		t.Run(field, func(t *testing.T) {
			var pin string
			ready := make(chan struct{})
			server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				<-ready
				reply := map[string]any{
					"product": "grigdesk",
					"fp":      pin,
					"name":    "Сервер",
					"device":  map[string]string{"id": "test"},
				}
				reply[field] = "wrong"
				w.Header().Set("X-GrigDesk-Api", "0.1")
				if err := json.NewEncoder(w).Encode(reply); err != nil {
					t.Error(err)
				}
			}))
			defer server.Close()
			cert := server.TLS.Certificates[0]
			sum := sha256.Sum256(cert.Certificate[0])
			pin = hex.EncodeToString(sum[:])
			close(ready)
			_, value, _ := strings.Cut(server.URL, "127.0.0.1:")
			port, err := strconv.Atoi(value)
			if err != nil {
				t.Fatal(err)
			}
			remote := NewRemote(-1, Server{Host: "127.0.0.1", Port: port, Pin: pin}, cert)
			if remote == nil {
				t.Fatal("Не создан транспорт")
			}
			defer remote.client.CloseIdleConnections()
			if name, failure := remote.Check(t.Context()); name != "" || failure != "identityMismatch" {
				t.Fatal(name, failure)
			}
		})
	}
}
