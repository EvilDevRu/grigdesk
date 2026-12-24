//go:build linux && !android

package relay

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"

	"grigdesk.local/tools/client/core/internal/testserver"
	"grigdesk.local/tools/client/core/platform/transport"
)

const (
	id    = "aaca4024-9886-4bdf-b836-98c4da3275b8"
	relay = "r0123456789abcdef"
)

func setupQuery() Query {
	return Query{Kind: "create", ServerFp: strings.Repeat("a", 64),
		SSH:    access{Address: transport.Address{Host: "VPS.Example", Port: 22}, User: "root"},
		Public: transport.Address{Port: 443}}
}

func sampleJob(t *testing.T, phase string) job {
	t.Helper()
	in, failure := setupQuery().setup()
	if failure != "" {
		t.Fatal(failure)
	}
	return job{ID: id, Revision: 3, State: phase, input: in,
		HostKey: &hostKey{Decision: "accepted", Fingerprint: "SHA256:" + strings.Repeat("A", 43) + "="}}
}

// Передача не меняет ревизию подтверждения. Не показываем прежний шаг
// после перехода к проверке канала, устаревшие ответы не ломают восстановление.
func TestProgress(t *testing.T) {
	for _, step := range []struct {
		state string
		value progress
		valid bool
	}{
		{"preflight", progress{"download", 0, 100}, true},
		{"preflight", progress{"download", 100, 100}, true},
		{"preflight", progress{Stage: "unpack"}, true},
		{"installing", progress{"upload", 40, 100}, true},
		{"installing", progress{Stage: "activate"}, true},
		{"installing", progress{"download", 40, 100}, false},
		{"installing", progress{"upload", -1, 100}, false},
		{"installing", progress{"upload", 101, 100}, false},
		{"installing", progress{"upload", 0, 0}, false},
		{"installing", progress{"other", 0, 100}, false},
		{"verifying", progress{"upload", 100, 100}, false},
	} {
		item := sampleJob(t, step.state)
		item.Progress = &step.value
		data, err := json.Marshal(item)
		if err != nil {
			t.Fatal(err)
		}
		result := decodeJob(data, id)
		if result.Error != "" || result.Job == nil || result.Job.Revision != item.Revision ||
			(result.Job.Progress != nil) != step.valid || step.valid && *result.Job.Progress != step.value {
			t.Errorf("Неверная передача состояния %v", step)
		}
	}
}

// Адрес VPS задаёт сразу SSH, публичную точку и имя. Изменение
// доверенного сервера должно сохранять идентификатор без создания нового.
func TestSetupAndRestore(t *testing.T) {
	q := setupQuery()
	in, failure := q.setup()
	if failure != "" || in.Name != "vps.example" || in.Mode != "setup" || in.Public.Host != in.SSH.Host ||
		in.CandidateHost != "vps.example" || in.RequestID == "" {
		t.Fatal("Параметры установки не совпали с формой")
	}
	q.RelayID = relay
	q.Public.Host = "Desk.Example"
	q.SSH.Host = "2001:db8::1"
	q.Name = "Игнорируется"
	restore, failure := q.setup()
	if failure != "" || restore.RequestID == in.RequestID || restore.Mode != "restore" ||
		restore.Name != "" || restore.RelayID != relay || restore.CandidateHost != "2001:db8::1" ||
		restore.Public.Host != "desk.example" {
		t.Fatal("Потеряны исходный маршрут или параметры VPS")
	}
	for _, mutate := range []func(*Query){
		func(q *Query) {
			q.SSH.Host = "ssh://user:password@host"
		},
		func(q *Query) {
			q.SSH.User = "root@host"
		},
		func(q *Query) {
			q.SSH.Port = 65536
		},
		func(q *Query) {
			q.Public.Port = 0
		},
		func(q *Query) {
			q.Public.Host = "127.0.0.1"
		},
		func(q *Query) {
			q.Public.Host = "::1"
		},
		func(q *Query) {
			q.ServerFp = "bad"
		},
		func(q *Query) {
			q.Name = strings.Repeat("я", 41)
		},
		func(q *Query) {
			q.RelayID = "../outside"
		},
	} {
		q := setupQuery()
		mutate(&q)
		if _, failure := q.setup(); failure == "" {
			t.Error("Приняты некорректные данные")
		}
	}
}

// Обычный вход не принимает секреты и неполные подтверждения.
// Ни одна из таких команд не должна дойти до сервера.
func TestNoImplicitMutations(t *testing.T) {
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		t.Error("Запрос без согласия")
	})
	for _, q := range []Query{
		{Kind: "credentials", ID: id, Revision: 3}, {Kind: "cancel", ID: "../outside", Revision: 1},
		{Kind: "host-key", ID: id, Revision: 1, Decision: "accept", ChallengeID: id},
		{Kind: "start", ID: id, Revision: 3}, {Kind: "check", ID: id}, {Kind: "disconnect", RelayID: relay},
		{Kind: "disconnect", RelayID: "../other"},
	} {
		if Handle(t.Context(), port, q).Error == "" {
			t.Error("Неверная команда", q.Kind)
		}
	}
	if Handle(t.Context(), 0, setupQuery()).Error != "settingsDemoOnly" {
		t.Fatal("Установка в демо")
	}
}

// Повтор на свободном порту убирает устаревшее предложение сменить порт.
// Отдельный VPS и восстановление после удалённых изменений остаются видны.
func TestPendingJobs(t *testing.T) {
	busy := sampleJob(t, "failed")
	busy.Error = &jobError{Code: "relay_port_busy"}
	other := sampleJob(t, "failed")
	other.SSH.Host = "other.example"
	other.Error = &jobError{Code: "relay_port_busy"}
	finished := sampleJob(t, "ready")
	finished.RelayID = relay
	finished.Public.Port = 8443
	pending := sampleJob(t, "recovery_required")
	pending.RelayID = relay
	pending.Error = &jobError{Code: "relay_resume_required"}
	cancelled := sampleJob(t, "interrupted")
	cancelled.Error = &jobError{Code: "deployment_cancelled"}
	wrong := sampleJob(t, "draft")
	wrong.ExpectedServerFp = strings.Repeat("b", 64)
	jobs := []job{busy, other, finished, pending, cancelled, wrong}
	filtered := pendingJobs(jobs, busy.ExpectedServerFp)
	if len(filtered) != 2 || filtered[0].State != "recovery_required" || filtered[1].SSH != other.SSH {
		t.Fatal("Потеряно актуальное задание или возвращена старая ошибка")
	}
	if len(pendingJobs([]job{busy, cancelled}, busy.ExpectedServerFp)) != 1 {
		t.Fatal("Отмена скрыла предыдущую неудачную попытку")
	}
}

// Потерянный ответ не должен создавать второе задание. Сеанс читает
// запись с тем же идентификатором, дополнительные поля не выходят в Qt.
func TestReconcileCreate(t *testing.T) {
	var sent input
	var calls atomic.Int32
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		switch calls.Add(1) {
		case 1:
			if r.Method != "POST" || r.URL.Path != deployments ||
				json.NewDecoder(r.Body).Decode(&sent) != nil || sent.RequestID == "" {
				t.Error("Нарушен контракт создания")
			}
			io.WriteString(w, "{")
		case 2:
			if r.Method != "GET" || r.URL.Query().Get("requestId") != sent.RequestID {
				t.Error("Вместо чтения квитанции повторена запись")
			}
			item := job{ID: id, input: sent, State: "draft", Revision: 1}
			raw, _ := json.Marshal(item)
			fmt.Fprintf(w, `{"jobs":[%s,"password":"confidential"}]}`, raw[:len(raw)-1])
		default:
			t.Error("Неожиданный повтор")
		}
	})
	reply := Handle(t.Context(), port, setupQuery())
	snapshot, _ := json.Marshal(reply)
	if reply.Job == nil || reply.Job.ID != id || calls.Load() != 2 ||
		bytes.Contains(snapshot, []byte("confidential")) {
		t.Fatal("Не восстановлено задание", reply.Error)
	}
}

// Проверяем оба варианта входа и потерю ответа после приёма данных.
// Закрытый запрос не повторяется, а исходный массив затирается.
func TestCredentialBoundary(t *testing.T) {
	for _, key := range []bool{false, true} {
		item := sampleJob(t, "awaiting_credentials")
		var sent atomic.Int32
		port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
			if r.Method == "GET" && r.URL.Path == deployments+"/"+id {
				json.NewEncoder(w).Encode(item)
				return
			}
			sent.Add(1)
			var body struct {
				Revision                                    int
				AttemptID, Password, Passphrase, PrivateKey string
			}
			if r.Method != "POST" || r.URL.Path != deployments+"/"+id+"/credentials" ||
				r.Header.Get("Content-Type") != "application/octet-stream" || r.Header.Get("Origin") == "" ||
				json.NewDecoder(r.Body).Decode(&body) != nil || body.AttemptID == "" || body.Revision != 3 {
				t.Error("Неверный канал реквизитов")
			}
			if key && (body.PrivateKey != "PEM" || body.Password != "" || body.Passphrase != "секрет") ||
				!key && (body.Password != "пароль" || body.PrivateKey != "") {
				t.Error("Смешаны варианты входа")
			}
			item.State = "preflight"
			item.Revision++
			w.WriteHeader(503)
		})
		q := Query{Kind: "credentials", ID: id, Revision: 3, UseKey: key, SSH: item.SSH,
			ServerFp: item.ExpectedServerFp, Fingerprint: item.HostKey.Fingerprint}
		secret := []byte("пароль")
		if key {
			secret = []byte("PEM\x00секрет")
		}
		out := Credentials(t.Context(), port, q, secret)
		if out.Job == nil || out.Job.State != "preflight" || sent.Load() != 1 ||
			!bytes.Equal(secret, make([]byte, len(secret))) {
			t.Fatal("Ошибка закрытого входа", out.Error)
		}
	}
}

// Самого совпадения номера задания недостаточно. Перед передачей пароля
// должны совпасть текущий шаг, адрес, пользователь и ключ SSH.
func TestStaleCredentialRequest(t *testing.T) {
	for _, state := range []string{"awaiting_host_key", "awaiting_credentials", "installing"} {
		item := sampleJob(t, state)
		if state == "awaiting_host_key" {
			item.HostKey.Decision = "trust_required"
			item.HostKey.ChallengeID = id
		}
		port := testserver.ReadOnly(t, func(w http.ResponseWriter, path string) {
			json.NewEncoder(w).Encode(item)
		})
		q := Query{Kind: "credentials", ID: id, Revision: 3, SSH: item.SSH,
			ServerFp: item.ExpectedServerFp, Fingerprint: item.HostKey.Fingerprint}
		if state == "awaiting_credentials" {
			q.Fingerprint = "SHA256:" + strings.Repeat("B", 43)
			if Credentials(t.Context(), port, q, []byte("пример")).Error != "relayChanged" {
				t.Fatal("Проверка ключа подменена")
			}
			q.Fingerprint = item.HostKey.Fingerprint
			q.SSH.Host = "elsewhere.example"
		}
		if reply := Credentials(t.Context(), port, q, []byte("пример")); reply.Error != "relayChanged" {
			t.Fatal(state, reply.Error)
		}
	}
}

// В окне перечислены фиксированные действия. Запрещаем показывать
// неизвестный план и проверяем привязку запуска к выбранному выпуску.
func TestConfirmRevisionAndPreview(t *testing.T) {
	item := sampleJob(t, "awaiting_confirmation")
	p := &preview{Digest: strings.Repeat("c", 64), Changes: []string{
		"install_relay_binary", "create_service_user", "write_private_config", "enable_systemd",
	}}
	p.Artifact.Version = "0.2.0"
	p.Artifact.Digest = strings.Repeat("d", 64)
	item.Preview = p
	if !item.valid() {
		t.Fatal("Подтверждение выпуска не прочитано")
	}
	p.Changes[2] = "unknown"
	if item.valid() {
		t.Fatal("Нераспознанное изменение разрешено")
	}
	port := testserver.Session(t, func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Revision                 int
			RequestID, PreviewDigest string
		}
		if r.Method != "POST" || r.URL.Path != deployments+"/"+id+"/start" ||
			json.NewDecoder(r.Body).Decode(&body) != nil || body.PreviewDigest != p.Digest ||
			body.Revision != item.Revision || body.RequestID == "" {
			t.Error("Установка не привязана к показанной ревизии")
		}
		next := item
		next.Revision++
		next.State = "installing"
		next.Preview = nil
		json.NewEncoder(w).Encode(map[string]job{"job": next})
	})
	q := Query{Kind: "start", ID: id, Digest: p.Digest, Revision: item.Revision}
	if result := Handle(t.Context(), port, q); result.Job == nil || result.Job.State != "installing" {
		t.Fatal("Запуск не подтверждён", result.Error)
	}
}
