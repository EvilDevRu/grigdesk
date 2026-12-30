package update

import (
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"

	"grigdesk.local/tools/utilities/internal/installation"
)

// Проверка остановки следует за подтверждённым выходом владельца. Одного
// обрыва соединения недостаточно, даже если на порту уже другой процесс.
func TestConfirmServerStopped(t *testing.T) {
	for _, scenario := range []string{"closing", "listening", "dropping"} {
		t.Run(scenario, func(t *testing.T) {
			var calls atomic.Int32
			server := httptest.NewUnstartedServer(nil)
			server.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				if r.URL.Path != "/api/health" || r.Header.Get("X-GrigDesk-Token") != "" {
					t.Error("После выхода сервера нужен только запрос готовности без авторизации")
				}
				if scenario == "listening" {
					w.WriteHeader(http.StatusServiceUnavailable)
					return
				}
				if scenario == "closing" {
					_ = server.Listener.Close()
				}
				panic(http.ErrAbortHandler)
			})
			server.Start()
			defer server.Close()

			home := t.TempDir()
			port := server.Listener.Addr().(*net.TCPAddr).Port
			data := []byte(fmt.Sprintf("GRIGDESK_PORT=%d\n", port))
			if err := os.WriteFile(filepath.Join(home, ".env"), data, 0o600); err != nil {
				t.Fatal(err)
			}
			layout := &installation.Layout{Receipt: installation.Receipt{DataHome: home}}
			err := confirmServerStopped(t.Context(), layout)
			if scenario == "closing" {
				if err != nil || calls.Load() != 1 {
					t.Fatal("Порт закрылся после обрыва соединения", err, calls.Load())
				}
				return
			}
			if err == nil || err.Error() != "release_server_still_running" {
				t.Fatal("Занятый порт принят за остановленный сервер", err)
			}
			if scenario == "listening" && calls.Load() != 1 || scenario == "dropping" && calls.Load() != 3 {
				t.Fatal("Неожиданное число запросов", calls.Load())
			}
		})
	}
}
