//go:build linux && !android

package connection

import (
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Берём свободный порт и описываем бинарную установку во временном XDG.
// Подставной сервер не читает данные реального экземпляра.
func prepareChild(t *testing.T) (string, string, string, int) {
	t.Helper()
	root := prepareLocal(t)
	t.Setenv("GRIGDESK_REQUIRE_VPN", "0")
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := listener.Addr().(*net.TCPAddr).Port
	listener.Close()

	binary := filepath.Join(root, "first", "bin", "grigdesk-server")
	runtime := filepath.Join(root, "data", "grigdesk", "desktop", "runtime.json")
	publish(t, filepath.Join(root, ".env"), fmt.Sprintf("GRIGDESK_PORT=%d\n", port), 0600)
	writeChildRuntime(t, root, runtime, binary)
	return root, runtime, binary, port
}

// Публикуем то же описание для первого и следующего поколения.
// Меняется только путь к бинарнику, адрес машины остаётся прежним.
func writeChildRuntime(t *testing.T, root, runtime, binary string) {
	t.Helper()
	publish(t, runtime, fmt.Sprintf(`{"version":4,"kind":"binary","home":%q,"binary":%q,"cliPaths":[]}`,
		root, binary), 0600)
}

// Запуск проходит через тот же обработчик, что и при открытии Qt.
// Результат ожидания транспорта проверяется отдельно от владения ребёнком.
func connectChild(t *testing.T, root string, port int) {
	t.Helper()
	Configure(filepath.Join(root, "profile"), port, nil)
	t.Cleanup(func() {
		shared.Lock()
		shared.client = nil
		shared.Unlock()
	})
	if reply := Handle(t.Context(), 0, Query{Kind: "discover"}); reply.Target != here {
		t.Fatal(reply)
	}
	if reply := Handle(t.Context(), 0, Query{Kind: "connect", Target: here}); !reply.Waiting || !reply.OwnsServer {
		t.Fatal(reply)
	}
}

// Заглушка управляет моментом выхода первого поколения. Для кода 75
// вовремя меняем описание, чтобы обнаружить повтор без перечитывания.
func TestChildRestartsOnlyOn75(t *testing.T) {
	for _, code := range []int{75, 0, 1} {
		t.Run(fmt.Sprint(code), func(t *testing.T) {
			root, runtime, binary, port := prepareChild(t)
			release := filepath.Join(root, "release")
			t.Cleanup(func() {
				_ = os.WriteFile(release, nil, 0600)
			})
			publish(t, binary, fmt.Sprintf(`#!/bin/sh
printf 'первый запуск\n' >&2
for i in 1 2 3 4 5; do
    test -f "$HOME/release" && exit %d
    /bin/sleep 1
done
exit 2
`, code), 0700)
			next := filepath.Join(root, "next", "bin", "grigdesk-server")
			publish(t, next, "#!/bin/sh\nprintf 'второй запуск\\n' >&2\nexit 0\n", 0700)
			log := filepath.Join(root, "state", "grigdesk-server.log")
			publish(t, log, "старый журнал\n", 0600)

			connectChild(t, root, port)
			writeChildRuntime(t, root, runtime, next)
			publish(t, release, "", 0600)
			waitChildCondition(t, "Владение дочерним процессом не снято", func() bool {
				shared.Lock()
				defer shared.Unlock()
				return shared.client.child == nil
			})

			want := "старый журнал\nпервый запуск\n"
			if code == 75 {
				want += "второй запуск\n"
			}
			if got, err := os.ReadFile(log); err != nil || string(got) != want {
				t.Fatal("Журнал запусков", string(got), err)
			}
		})
	}
}

// У Go нет обработчика выхода для Qt: ОС закрывает родительский сокет.
// Пробный клиент завершается своим ходом, а ребёнок фиксирует EOF на fd 3.
func TestChildLosesParentChannel(t *testing.T) {
	if root := os.Getenv("GRIGDESK_QT_TEST_CHILD_HOME"); root != "" {
		connectChild(t, root, 0)
		return
	}
	root, _, binary, _ := prepareChild(t)
	publish(t, binary, `#!/bin/bash
IFS= read -r -t 5 -u 3 ignored
if test "$?" -eq 1; then
    printf 'канал закрыт\n' > "$HOME/eof"
fi
`, 0700)
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	client := exec.CommandContext(t.Context(), executable, "-test.run=^TestChildLosesParentChannel$")
	client.Env = append(os.Environ(), "GRIGDESK_QT_TEST_CHILD_HOME="+root)
	if out, err := client.CombinedOutput(); err != nil {
		t.Fatal(string(out), err)
	}
	waitChildCondition(t, "Ребёнок не получил EOF при выходе клиента", func() bool {
		data, err := os.ReadFile(filepath.Join(root, "eof"))
		return err == nil && string(data) == "канал закрыт\n"
	})
}

// Ограниченное ожидание даёт ОС завершить процесс и тестовому клиенту
// снять владение, не завязывая проверки на конкретную задержку планировщика.
func waitChildCondition(t *testing.T, message string, ready func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !ready() {
		if time.Now().After(deadline) {
			t.Fatal(message)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// Используем наблюдаемые значения и пробуем подменить настройки установки
// из среды окна. Путь окна дополняет пути установки только в конце.
func TestChildEnvironment(t *testing.T) {
	root := t.TempDir()
	blocked := []string{"LD_LIBRARY_PATH", "NODE_OPTIONS", "NODE_CHANNEL_FD", "GRIGDESK_DESKTOP_CHILD"}
	for _, key := range blocked {
		t.Setenv(key, "parent-value")
	}
	t.Setenv("HOME", root+"/home/test")
	t.Setenv("PATH", "/parent/first:/parent/second")
	t.Setenv("GRIGDESK_PORT", "65500")
	config := runtimeConfig{Root: root, Node: "/node/bin/node", CLIPaths: []string{"/tools"}}
	env := make(map[string]string)
	for _, entry := range config.environment(8143) {
		key, value, _ := strings.Cut(entry, "=")
		env[key] = value
	}
	for _, key := range blocked {
		if _, ok := env[key]; ok {
			t.Errorf("Переменная родителя %s передана серверу", key)
		}
	}
	path := root + "/bin:" + root + "/home/test/.local/bin:/node/bin:/tools:/parent/first:/parent/second"
	if env["PATH"] != path || env["GRIGDESK_PORT"] != "8143" {
		t.Fatal(env["PATH"], env["GRIGDESK_PORT"])
	}
}

// У живого клиента закрываем канал явно. Ожидание должно завершиться
// только после записи заглушкой результата, без запуска нового поколения.
func TestChildDrainBeforeWindowClose(t *testing.T) {
	root, _, binary, port := prepareChild(t)
	publish(t, binary, `#!/bin/bash
IFS= read -r -t 5 -u 3 ignored
test "$?" -eq 1 || exit 2
printf 'готово' > "$HOME/drained"
`, 0700)
	connectChild(t, root, port)

	child := Owned()
	if child == nil || child.Port() != port {
		t.Fatal("Потерян владелец")
	}
	if failure := child.Drain(t.Context()); failure != "" {
		t.Fatal(failure)
	}
	if raw, err := os.ReadFile(filepath.Join(root, "drained")); err != nil || string(raw) != "готово" {
		t.Fatal("Не дождались сервера", err)
	}
}
