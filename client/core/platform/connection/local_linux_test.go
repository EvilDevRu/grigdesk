//go:build linux && !android

package connection

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"os/user"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

// Окружение целиком указывает на тестовые каталоги. Только подставной
// systemctl из этой папки может получить запрос запуска от теста.
func prepareLocal(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	t.Setenv("HOME", root)
	t.Setenv("XDG_DATA_HOME", root+"/data")
	t.Setenv("XDG_CONFIG_HOME", root+"/config")
	t.Setenv("GRIGDESK_ENV_FILE", "")
	t.Setenv("GRIGDESK_PORT", "")
	t.Setenv("GRIGDESK_HOME", "")
	t.Setenv("GRIGDESK_LOG", "")
	t.Setenv("PATH", root)
	return root
}

// Файлы временной установки публикуются от имени пользователя теста.
// Отдельные тесты затем меняют права или подменяют содержимое.
func publish(t *testing.T, path, value string, mode os.FileMode) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(value), mode); err != nil {
		t.Fatal(err)
	}
}

// Только файл установки позволяет выбирать этот компьютер. Один .env
// или каталог данных от прежней версии не являются признаком установки.
func TestLinuxMarkers(t *testing.T) {
	root := prepareLocal(t)
	publish(t, root+"/.grigdesk/.env", "GRIGDESK_PORT=8122", 0600)
	if got := detectLocal(); got.port != 0 || got.failure != "" {
		t.Fatal(got)
	}
	path := root + "/data/grigdesk/desktop/runtime.json"
	for _, test := range []struct {
		description string
		port        int
	}{
		{`{"version":1,"root":"/source","node":"/runtime/bin/node"}`, 8122},
		{`{"version":2,"root":"/source","node":"/runtime/bin/node","home":"/example/home"}`, 8140},
		{`{"version":3,"kind":"sea","root":"/release","home":"/example/home"}`, 8140},
		{`{"version":4,"kind":"binary","binary":"/bin/grigdesk-server",` +
			`"home":"/example/home","cliPaths":[]}`, 8140},
	} {
		publish(t, path, strings.ReplaceAll(test.description, "/example/home", root+"/home"), 0600)
		if got := detectLocal(); got.port != test.port || got.start == nil || got.failure != "" {
			t.Fatal(got)
		}
	}
	t.Setenv("GRIGDESK_PORT", "9200")
	if got := detectLocal(); got.port != 9200 {
		t.Fatal(got)
	}

	for _, bad := range []string{
		`{}`,
		`{"version":5,"kind":"installed","installationId":"missing","home":"/missing","root":"/missing"}`,
		`{"version":4,"kind":"binary","binary":"/bin/sh","home":"/example/home","cliPaths":[]}`,
		`{"version":4,"kind":"binary","binary":"/bin/grigdesk-server","home":"/example/home"}`,
		`{"version":4,"kind":"binary","binary":"/bin/grigdesk-server","home":"/x","cliPaths":["bin"]}`,
		`{"version":1,"root":"/source","node":"/runtime/bin/node","cliPaths":["/x"]}`,
		`{"version":2,"root":"/source","node":"node","home":"/example/home"}`,
	} {
		publish(t, path, bad, 0600)
		if got := detectLocal(); got.failure != "installationBroken" || got.start != nil {
			t.Fatal(got)
		}
	}
	if err := os.Chmod(path, 0666); err != nil {
		t.Fatal(err)
	}
	if _, err := marker(path); err == nil {
		t.Fatal("Общедоступная регистрация принята")
	}
	if err := os.Symlink(path, path+".link"); err != nil {
		t.Fatal(err)
	}
	if _, err := marker(path + ".link"); err == nil {
		t.Fatal("Разрешён переход по ссылке")
	}
}

// Проверяем установку только со службой. У рабочего и запускающегося юнита
// второго запуска нет, при несовпадении каталога управление запрещено.
func TestManagedService(t *testing.T) {
	root := prepareLocal(t)
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := listener.Addr().(*net.TCPAddr).Port
	listener.Close()

	unit := fmt.Sprintf("[Service]\nExecStart=/bin/node %s/server/src/app.ts\n"+
		"WorkingDirectory=%s/server\nEnvironmentFile=-%s/.env\n", root, root, root)
	publish(t, root+"/config/systemd/user/"+unitName, unit, 0600)
	publish(t, root+"/.env", "GRIGDESK_PORT='"+strconv.Itoa(port)+"'\n", 0600)
	publish(t, root+"/systemctl", `#!/bin/sh
if test "$1 $2 $3" = "--user show grigdesk-server.service"; then
    printf 'LoadState=loaded\nActiveState=%s\nWorkingDirectory=%s\n' "$SERVICE_STATE" "$SERVICE_DIR"
elif test "$*" = "--user start --no-block grigdesk-server.service"; then
    printf x >> "$HOME/starts"
else
    exit 1
fi
`, 0700)
	local := detectLocal()
	if local.port != port || local.failure != "" || local.start == nil {
		t.Fatal(local)
	}
	t.Setenv("SERVICE_STATE", "inactive")
	t.Setenv("SERVICE_DIR", "/another/server")
	if _, failure := local.start(t.Context()); failure != "startFailed" {
		t.Fatal("Запрошено управление чужой установкой")
	}

	t.Setenv("SERVICE_DIR", root+"/server")
	for _, state := range []string{"active", "activating", "inactive"} {
		t.Setenv("SERVICE_STATE", state)
		if _, reason := local.start(t.Context()); reason != "" {
			t.Fatal(state, reason)
		}
	}
	starts, err := os.ReadFile(root + "/starts")
	if err != nil || string(starts) != "x" {
		t.Fatal("Ожидался единственный запуск остановленной службы", err)
	}
}

// Регистрация версии 5 и служба без окна должны открыть одно поколение.
// Вместо настоящей maintenance работает проверяемый файл во временной папке.
func TestInstalledLauncher(t *testing.T) {
	home := prepareLocal(t)
	root := home + "/app"
	data := home + "/state"
	const id = "00000000-0000-4000-8000-000000000025"
	const version = "generations/1.0.0"
	save := func(path string, value any) {
		t.Helper()
		content, err := json.Marshal(value)
		if err != nil {
			t.Fatal(err)
		}
		publish(t, path, string(content), 0600)
	}

	for _, sub := range []string{"bin", "server", "desktop"} {
		if err := os.MkdirAll(filepath.Join(root, version, sub), 0700); err != nil {
			t.Fatal(err)
		}
	}
	save(root+"/installation.json", map[string]any{
		"format": 1, "installationId": id, "uid": os.Getuid(), "root": root,
		"mode": "local", "channel": "dev", "dataHome": data, "userData": home + "/profile",
	})
	save(root+"/current.json", map[string]any{
		"format": 2, "installationId": id, "floor": "1.0.0",
		"desktop": version + "/desktop", "server": version + "/server", "control": version,
	})
	const script = `#!/bin/sh
test "$*" = "ctl-runtime server start" || exit 1
printf x >> calls
printf 'вывод команды\n'
printf 'ошибка команды\n' >&2
`
	command := root + "/update/maintenance"
	publish(t, command, script, 0700)
	save(command+".json", map[string]any{
		"schema": 1, "installationId": id, "size": len(script),
		"sha256": fmt.Sprintf("%x", sha256.Sum256([]byte(script))),
	})

	t.Setenv("GRIGDESK_PORT", "8124")
	publish(t, data+"/.env", "GRIGDESK_PORT=8123", 0600)
	path := home + "/data/grigdesk/desktop/runtime.json"
	save(path, map[string]any{
		"version": 5, "kind": "installed", "root": root, "home": data,
		"installationId": id, "cliPaths": []string{},
	})
	local := detectLocal()
	if local.port != 8123 || local.start == nil {
		t.Fatal(local)
	}
	if child, failure := local.start(t.Context()); failure != "" || child != nil {
		t.Fatal(failure)
	}
	log, err := os.ReadFile(data + "/state/grigdesk-server.log")
	if err != nil || string(log) != "вывод команды\nошибка команды\n" {
		t.Fatal("Вывод maintenance не записан в журнал", err)
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	unit := fmt.Sprintf("# GrigDesk installationId=%s\n[Service]\nExecStart=%q\n"+
		"WorkingDirectory=%q\nEnvironmentFile=-%q\n", id, root+"/bin/grigdesk-server", root, data+"/.env")
	publish(t, home+"/config/systemd/user/"+unitName, unit, 0600)
	local = detectLocal()
	if local.port != 8123 || local.start == nil {
		t.Fatal(local)
	}
	publish(t, command, strings.Replace(script, "printf x", "printf y", 1), 0700)
	if _, failure := local.start(t.Context()); failure != "startFailed" {
		t.Fatal("Проверка подменённого файла не остановила запуск")
	}
	calls, err := os.ReadFile(root + "/calls")
	if err != nil || string(calls) != "x" {
		t.Fatal("Должен вызываться только проверенный файл", err)
	}
}

// Git и установщик на Linux с личной группой оставляют запись группе.
// Эта уступка касается исходников и юнита, но не исполняемого пакета или runtime.
func TestSourcePermissions(t *testing.T) {
	root := t.TempDir()
	path := root + "/app.ts"
	publish(t, path, "fixture", 0600)
	if err := os.Chmod(path, 0664); err != nil {
		t.Fatal(err)
	}
	owner, err := user.Current()
	if err != nil {
		t.Fatal(err)
	}
	group, err := user.LookupGroupId(owner.Gid)
	if err != nil {
		t.Fatal(err)
	}
	want := group.Name == owner.Username && owner.Gid == strconv.Itoa(os.Getgid())
	if trusted(path, false, true) != want {
		t.Fatal("Права исходника расходятся с основной группой")
	}
	if _, err := marker(path); err == nil {
		t.Fatal("Правило исходников не должно действовать на описание запуска")
	}
	if err := os.Chmod(path, 0775); err != nil {
		t.Fatal(err)
	}
	if trusted(path, true, false) {
		t.Fatal("Запись группы в исполняемый файл разрешена")
	}
	if err := os.Chmod(path, 0666); err != nil {
		t.Fatal(err)
	}
	if trusted(path, false, true) {
		t.Fatal("Запись постороннего пользователя в исходник разрешена")
	}
}
