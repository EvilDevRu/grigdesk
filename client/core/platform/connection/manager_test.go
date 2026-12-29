package connection

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"grigdesk.local/tools/client/core/platform/transport"
)

// Независимые клиенты теста не читают окружение машины, системную связку
// или реальный рабочий профиль. Транспорт освобождается между сценариями.
func testManager(t *testing.T) *manager {
	t.Helper()
	t.Cleanup(func() {
		transport.Select(nil)
	})
	return &manager{
		dir: t.TempDir(),
		discover: func() installation {
			return installation{}
		},
		vault: func(string) (string, bool) {
			t.Fatal("Локальная машина не должна обращаться к связке ключей")
			return "", false
		},
	}
}

// Один набор векторов используют сервер, desktop и Qt. Проверяем декодирование
// адреса, всех байтов пина и кода, включая граничные и некорректные строки.
func TestPairingVectors(t *testing.T) {
	raw, err := os.ReadFile("../../../../tests/fixtures/pairing-vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var vectors struct {
		Valid []struct {
			Name, Text string
			Payload    struct {
				Host, Fp, Code string
				Port           int
			}
		}
		Invalid []struct{ Name, Text, Code string }
	}
	if json.Unmarshal(raw, &vectors) != nil || len(vectors.Valid) < 3 || len(vectors.Invalid) == 0 {
		t.Fatal("Не прочитаны общие примеры прямой привязки")
	}
	for _, v := range vectors.Valid {
		got, failure := decodePairing(" " + strings.ToLower(v.Text) + "\n")
		if failure != "" || got.server.Host != v.Payload.Host || got.server.Port != v.Payload.Port ||
			got.server.Pin != v.Payload.Fp || got.code != v.Payload.Code {
			t.Error(v.Name)
		}
	}
	for _, v := range vectors.Invalid {
		expected := "invalidPairing"
		if v.Code == "unsupported_address" {
			expected = "unsupportedAddress"
		}
		if _, failure := decodePairing(v.Text); failure != expected {
			t.Error(v.Name, failure)
		}
	}
}

// Настройки машины должны пережить перестановку профилей и смену адреса.
// У двух серверов с одинаковыми именами и адресами разные черновики.
func TestComputerStorageKey(t *testing.T) {
	m := testManager(t)
	a := profile{Server: transport.Server{
		Host: "example.org",
		Port: 8140,
		Pin:  strings.Repeat("a", 64),
	}}
	b := a
	b.Pin = strings.Repeat("b", 64)
	m.saved.Remotes = []profile{a, b}

	first := m.snapshot(-1, -1).Computers
	key := first[0].StorageKey
	if key == "" || key == a.Pin || key == first[1].StorageKey {
		t.Fatal("Профили не получили отдельные ключи хранения")
	}

	a.Host = "other.example.org"
	m.saved.Remotes = []profile{b, a}
	if m.snapshot(-2, -2).Computers[1].StorageKey != key {
		t.Fatal("Ключ хранения изменился вместе с номером или адресом")
	}
}

// Нулевая конфигурация клиента остаётся на экране привязки. Занятый порт
// и ошибка доступа не трактуются как остановленная локальная служба.
func TestLocalDiscovery(t *testing.T) {
	m := testManager(t)
	ctx := t.Context()
	if reply := m.load(); reply.Target != 0 || reply.Port != 0 || reply.Error != "" {
		t.Fatal(reply)
	}

	starts := 0
	m.discover = func() installation {
		return installation{port: 8801, start: func(context.Context) (*Child, string) {
			starts++
			return nil, ""
		}}
	}
	if reply := m.load(); reply.Target != here || len(reply.Computers) != 1 || reply.Port != 0 {
		t.Fatal(reply)
	}
	outcome := ""
	m.check = func(context.Context, int) string {
		return outcome
	}
	connect := Query{Kind: "connect", Target: here}
	if result := m.request(ctx, connect); result.Port != 8801 || starts != 0 {
		t.Fatal(result)
	}
	for _, outcome = range []string{"portConflict", "access", "offline", "incompatible"} {
		if result := m.request(ctx, connect); result.Error != outcome || starts != 0 {
			t.Fatal(result, starts)
		}
	}

	outcome = "refused"
	if result := m.request(ctx, Query{Kind: "recover", Target: here}); result.Error != "offline" || starts != 0 {
		t.Fatal("Фоновая проверка запустила сервер", result, starts)
	}
	if result := m.request(ctx, connect); !result.Waiting || starts != 1 {
		t.Fatal(result)
	}
	for range 4 {
		if reply := m.request(ctx, Query{Kind: "wait"}); !reply.Waiting || starts != 1 {
			t.Fatal(reply)
		}
	}
	m.deadline = time.Time{}
	if reply := m.request(ctx, Query{Kind: "ping"}); reply.Error != "offline" || starts != 1 {
		t.Fatal(reply)
	}

	outcome = ""
	if result := m.request(ctx, Query{Kind: "recover", Target: here}); result.Port != 8801 || starts != 1 {
		t.Fatal(result)
	}
}

// Даём запросу wait дождаться реального истечения срока запуска.
// Контекст вызывающей стороны при этом остаётся действующим.
func TestLocalStartDeadline(t *testing.T) {
	original := localStartTimeout
	localStartTimeout = 30 * time.Millisecond
	t.Cleanup(func() {
		localStartTimeout = original
	})
	ctx, cancel := context.WithTimeout(t.Context(), time.Second)
	defer cancel()
	m := testManager(t)
	m.discover = func() installation {
		return installation{port: 8140, start: func(context.Context) (*Child, string) {
			return nil, ""
		}}
	}
	m.check = func(context.Context, int) string {
		return "refused"
	}
	m.load()
	if reply := m.request(ctx, Query{Kind: "connect", Target: here}); !reply.Waiting {
		t.Fatal(reply)
	}
	m.check = func(checkCtx context.Context, _ int) string {
		<-checkCtx.Done()
		return "offline"
	}
	if reply := m.request(ctx, Query{Kind: "wait"}); reply.Error != "startTimeout" || ctx.Err() != nil {
		t.Fatal("Истёк не срок запуска сервера", reply, ctx.Err())
	}
}

// Вызов из ctl с портом данного сервера разрешает обычный запуск. При
// другом порте не трогаем установленный сервер, даже если на запрошенном тихо.
func TestExplicitPort(t *testing.T) {
	m := testManager(t)
	m.explicit = 9156
	registered, starts := 8140, 0
	m.discover = func() installation {
		return installation{port: registered, start: func(context.Context) (*Child, string) {
			starts++
			return nil, ""
		}}
	}
	m.check = func(_ context.Context, port int) string {
		if port != 9156 {
			t.Fatal(port)
		}
		return "refused"
	}
	if m.load().Target != here || m.openLocal(t.Context(), true).Error != "offline" || starts != 0 {
		t.Fatal("Посторонняя установка при явном локальном порте")
	}
	registered = m.explicit
	if reply := m.openLocal(t.Context(), true); !reply.Waiting || starts != 1 {
		t.Fatal(reply, starts)
	}
}

// Если профиль повреждён, не заменяем его пустой конфигурацией и
// не выбираем другую машину, даже когда установлена местная служба.
func TestInvalidProfile(t *testing.T) {
	m := testManager(t)
	m.discover = func() installation {
		return installation{port: 8140}
	}
	file := filepath.Join(m.dir, profileFile)
	if err := os.WriteFile(file, []byte(`{"selected":"other","remotes":[]}`), 0600); err != nil {
		t.Fatal(err)
	}
	if reply := m.load(); reply.Error != "profilesUnavailable" {
		t.Fatal(reply)
	}
}

// Смена порта может обнаружиться при ручном повторе. Если новый адрес
// недоступен, контроль связи продолжает проверять старый рабочий порт.
func TestFailedReconnectKeepsActivePort(t *testing.T) {
	m := testManager(t)
	port := 8001
	m.discover = func() installation {
		return installation{port: port}
	}
	var checked int
	m.check = func(_ context.Context, address int) string {
		checked = address
		if address == 8001 {
			return ""
		}
		return "portConflict"
	}

	if m.load().Target != here || m.openLocal(t.Context(), true).Port != 8001 {
		t.Fatal("Локальная машина не подключилась")
	}
	port = 8102
	if reply := m.openLocal(t.Context(), true); reply.Error != "portConflict" || checked != port {
		t.Fatal(reply, checked)
	}
	if reply := m.ping(t.Context()); reply.Error != "" || checked != 8001 {
		t.Fatal(reply, checked)
	}
}

// Порт уже отвечает, но вход к концу ожидания так и не готов. В этом
// случае человеку нужна причина отказа в доступе, а не общий тайм-аут.
func TestAccessErrorSurvivesDeadline(t *testing.T) {
	m := testManager(t)
	m.local = installation{port: 8001}
	m.deadline = time.Now().Add(-time.Second)
	m.check = func(context.Context, int) string {
		return "access"
	}
	if reply := m.openLocal(t.Context(), false); reply.Error != "access" {
		t.Fatal(reply)
	}
}

// Явный выход отменяет и автоматический выбор при следующем запуске.
// Скрытую локальную установку можно вернуть тем же обычным подключением.
func TestDisconnectLocal(t *testing.T) {
	ctx := t.Context()
	m := testManager(t)
	m.discover = func() installation {
		return installation{port: 8140}
	}
	m.check = func(context.Context, int) string {
		return ""
	}
	m.load()
	connect := Query{Kind: "connect", Target: here}
	if result := m.request(ctx, connect); result.Port != 8140 {
		t.Fatal(result)
	}

	m.child = &Child{port: 8140}
	if r := m.request(ctx, Query{Kind: "disconnect", Target: here}); r.Error != "" || r.Port != 0 {
		t.Fatal(r)
	}
	if r := m.load(); r.Target != 0 || len(r.Computers) != 1 || m.child == nil {
		t.Fatal(r)
	}
	if r := m.request(ctx, Query{Kind: "remove", Target: here}); r.Error != "" {
		t.Fatal(r)
	}
	if r := m.load(); r.Target != 0 || !r.HiddenLocal || len(r.Computers) != 0 {
		t.Fatal(r)
	}
	if r := m.request(ctx, connect); r.Port != 8140 || r.HiddenLocal || m.load().Target != here {
		t.Fatal(r)
	}
}

// Разовый запуск с портом не отменяет прежнее отключение. После
// возврата к выбору кнопка локального входа снова сохраняет решение.
func TestExplicitPortAfterDisconnect(t *testing.T) {
	ctx := t.Context()
	m := testManager(t)
	m.explicit = 8140
	m.check = func(context.Context, int) string {
		return ""
	}
	if err := saveProfiles(m.dir, profiles{Selected: disconnected}); err != nil {
		t.Fatal(err)
	}
	connect := Query{Kind: "connect", Target: here}
	if m.load().Target != here || m.request(ctx, connect).Port != 8140 || m.saved.Selected != disconnected {
		t.Fatal("Разовый порт изменил сохранённый выбор")
	}

	m.request(ctx, Query{Kind: "remove", Target: here})
	if r := m.request(ctx, connect); r.Port != 8140 || m.saved.HiddenLocal || m.saved.Selected != localID {
		t.Fatal(r)
	}
}

// Удаляем профиль перед выбранным, пока доступен настоящий тестовый TLS-канал.
// Отказ записи не меняет ни список, ни канал. После удаления вход по старому номеру закрыт.
func TestRemoveComputer(t *testing.T) {
	ctx := t.Context()
	m := testManager(t)
	p := newPeer(t)
	m.vault = func(input string) (string, bool) {
		return input, true
	}
	m.load()
	m.saved.Remotes = []profile{{
		Name: "Другая машина",
		Server: transport.Server{
			Host: "example.org",
			Port: 8140,
			Pin:  strings.Repeat("a", 64),
		},
	}}
	m.snapshot(0, 0)
	m.request(ctx, Query{Kind: "preview", Text: p.payload})
	if r := m.request(ctx, Query{Kind: "pair"}); r.Port != -2 {
		t.Fatal(r)
	}

	remove := Query{Kind: "remove", Target: -1}
	r := m.request(ctx, remove)
	if r.Port != -2 || len(r.Computers) != 1 || r.Computers[0].ID != -2 || !transport.Valid(-2) {
		t.Fatal(r)
	}
	if r := m.request(ctx, remove); r.Error != "invalid" {
		t.Fatal(r)
	}
	dir := m.dir
	m.dir = filepath.Join(dir, profileFile)
	remove.Target = -2
	r = m.request(ctx, remove)
	if r.Error != "profilesUnavailable" || !transport.Valid(-2) || len(m.saved.Remotes) != 1 {
		t.Fatal(r)
	}
	m.dir = dir
	r = m.request(ctx, Query{Kind: "disconnect", Target: -2})
	if r.Error != "" || transport.Valid(-2) || m.load().Target != 0 {
		t.Fatal(r)
	}
	if r := m.request(ctx, Query{Kind: "connect", Target: -2}); r.Port != -2 {
		t.Fatal(r)
	}
	calls := p.calls.Load()
	r = m.request(ctx, remove)
	if r.Error != "" || r.Port != 0 || transport.Valid(-2) || p.calls.Load() != calls {
		t.Fatal(r)
	}
	if r := m.load(); r.Error != "" || r.Target != 0 || len(r.Computers) != 0 {
		t.Fatal(r)
	}
	if r := m.request(ctx, Query{Kind: "connect", Target: -2}); r.Error != "invalid" {
		t.Fatal(r)
	}
}

// Проверяем запуск отдельной службы без дочернего процесса ядра.
// До получения доступа сервер не становится транспортом рабочих разделов.
func TestLocalServiceWait(t *testing.T) {
	m := testManager(t)
	m.discover = func() installation {
		return installation{port: 8140, serviceWait: time.Minute}
	}
	reason := "refused"
	m.check = func(context.Context, int) string {
		return reason
	}
	if reply := m.load(); reply.Target != here {
		t.Fatal(reply)
	}

	ctx := t.Context()
	if reply := m.openLocal(ctx, true); !reply.Waiting || m.activePort != 0 || m.child != nil {
		t.Fatal(reply)
	}

	reason = "access"
	if reply := m.openLocal(ctx, false); !reply.Waiting || m.activePort != 0 {
		t.Fatal(reply)
	}

	reason = ""
	if reply := m.openLocal(ctx, false); reply.Port != 8140 || !m.deadline.IsZero() {
		t.Fatal(reply)
	}

	reason = "portConflict"
	if reply := m.openLocal(ctx, true); reply.Error == "" || reply.Waiting {
		t.Fatal(reply)
	}
}
