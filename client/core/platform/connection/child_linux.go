//go:build linux && !android

package connection

import (
	"context"
	"errors"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"grigdesk.local/tools/utilities/ctl/desktop"
)

// При самостоятельном запуске доверяем файлам установки, а не командам
// из каталога запуска или PATH. Пути из профиля машины сюда не поступают.
func trusted(path string, executable, source bool) bool {
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() {
		return false
	}
	if info.Mode().Perm()&0022 != 0 && (!source || !privateWrite(info)) {
		return false
	}

	uid := int(info.Sys().(*syscall.Stat_t).Uid)
	return (uid == os.Getuid() || uid == 0) && (!executable || info.Mode().Perm()&0111 != 0)
}

// Для старых описаний без службы используем штатную точку входа сервера.
// Одиночный ELF сам проверяет пакет и готовит поколение при обычном запуске.
func (r runtimeConfig) command() *exec.Cmd {
	switch r.Version {
	case 1, 2:
		entry := filepath.Join(r.work, "src", "app.ts")
		if trusted(r.Node, true, false) && trusted(entry, false, true) {
			return exec.Command(r.Node, entry)
		}
	case 3:
		entry := filepath.Join(r.work, "grigdesk-server")
		if trusted(entry, true, false) {
			return exec.Command(entry)
		}
	case 4:
		if trusted(r.Binary, true, false) {
			return exec.Command(r.Binary)
		}
	}
	return nil
}

// Секреты файла настроек читает сам сервер. В дочерний процесс не переносятся
// пути к библиотекам Qt, чужой канал IPC и признаки управления через systemd.
func (r runtimeConfig) environment(port int) []string {
	var env []string
	for _, entry := range os.Environ() {
		key, _, _ := strings.Cut(entry, "=")
		switch key {
		case "GRIGDESK_HOME", "GRIGDESK_ENV_FILE", "GRIGDESK_PORT", "GRIGDESK_DESKTOP_CHILD",
			"NODE_CHANNEL_FD", "NODE_CHANNEL_SERIALIZATION_MODE", "NODE_OPTIONS", "LD_LIBRARY_PATH",
			"APPIMAGE", "APPDIR", "INVOCATION_ID", "NOTIFY_SOCKET", "JOURNAL_STREAM", "PATH":
			continue
		}
		env = append(env, entry)
	}
	dirs := []string{filepath.Join(r.Root, "bin"), filepath.Join(os.Getenv("HOME"), ".local/bin")}
	if r.Node != "" {
		dirs = append(dirs, filepath.Dir(r.Node))
	}
	dirs = append(dirs, r.CLIPaths...)
	return append(env, "PATH="+strings.Join(dirs, ":")+":"+os.Getenv("PATH"),
		"GRIGDESK_HOME="+r.Home, "GRIGDESK_ENV_FILE="+r.envFile, "GRIGDESK_PORT="+strconv.Itoa(port))
}

// Для защищённого запуска действует та же проверка маршрута, что у службы.
// Отсутствие проверки или отказ не разрешает запуск без VPN.
func (r runtimeConfig) vpnReady(ctx context.Context, settings map[string]string) bool {
	var env []string
	for _, key := range []string{"GRIGDESK_REQUIRE_VPN", "GRIGDESK_VPN_IFACE", "GRIGDESK_VPN_PROBE"} {
		value, ok := os.LookupEnv(key)
		if !ok {
			value = settings[key]
		}
		if key == "GRIGDESK_REQUIRE_VPN" {
			switch value {
			case "", "0", "no", "false":
				return true
			}
		}
		env = append(env, key+"="+value)
	}
	gate := filepath.Join(r.Root, "deploy", "require-vpn.sh")
	if !trusted(gate, true, r.Version <= 2) {
		return false
	}
	cmd := exec.CommandContext(ctx, gate)
	cmd.Env = append(env, "PATH=/usr/bin:/bin:/usr/sbin:/sbin")
	return cmd.Run() == nil
}

// Один держатель блокировки на runtime.json, даже если открыли два окна.
// После медленной проверки маршрута ещё раз убеждаемся, что порт свободен.
func (r runtimeConfig) launch(ctx context.Context, env map[string]string, port int) (*Child, string) {
	name := filepath.Join(userPath("XDG_DATA_HOME", ".local/share"), "grigdesk", "desktop", "runtime.json")
	file, err := os.OpenFile(name, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, "installationBroken"
	}
	defer func() {
		if file != nil {
			file.Close()
		}
	}()
	err = syscall.Flock(int(file.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
	if errors.Is(err, syscall.EWOULDBLOCK) {
		return nil, ""
	}
	command := r.command()
	if err != nil || command == nil {
		return nil, "installationBroken"
	}
	if !r.vpnReady(ctx, env) {
		return nil, "vpnRequired"
	}
	dialer := net.Dialer{Timeout: time.Second}
	conn, err := dialer.DialContext(ctx, "tcp", "127.0.0.1:"+strconv.Itoa(port))
	if err == nil {
		conn.Close()
		return nil, ""
	}
	if !errors.Is(err, syscall.ECONNREFUSED) || ctx.Err() != nil {
		return nil, "startFailed"
	}

	log, err := desktop.OpenServerLog(r.Home, env)
	if err != nil {
		return nil, "startFailed"
	}
	defer log.Close()
	if ctx.Err() != nil {
		return nil, "startFailed"
	}
	command.Env = r.environment(port)
	command.Dir = r.work
	command.Stdout = log
	command.Stderr = log
	child, failure := spawn(command, file)
	if child != nil {
		// Блокировка живёт до конца процесса и не наследуется его потомками.
		file = nil
	}
	return child, failure
}

// Node и launcher знают контракт desktopParent. Разрыв канала при выходе
// окна останавливает только своего ребёнка, службе и чужим PID сигналов нет.
func spawn(command *exec.Cmd, lock *os.File) (*Child, string) {
	pair, err := syscall.Socketpair(syscall.AF_UNIX, syscall.SOCK_STREAM|syscall.SOCK_CLOEXEC, 0)
	if err != nil {
		return nil, "startFailed"
	}
	parent := os.NewFile(uintptr(pair[0]), "qt")
	child := os.NewFile(uintptr(pair[1]), "server")
	defer child.Close()
	channel, err := net.FileConn(parent)
	parent.Close()
	if err != nil {
		return nil, "startFailed"
	}
	command.Env = append(command.Env, "GRIGDESK_DESKTOP_CHILD=1", "NODE_CHANNEL_FD=3")
	command.ExtraFiles = []*os.File{child}
	if err := command.Start(); err != nil {
		channel.Close()
		return nil, "startFailed"
	}

	process := &Child{channel: channel, done: make(chan struct{})}
	go io.Copy(io.Discard, channel)
	go func() {
		_ = command.Wait()
		lock.Close()
		channel.Close()
		process.code = command.ProcessState.ExitCode()
		close(process.done)
	}()
	return process, ""
}
