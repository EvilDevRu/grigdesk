//go:build windows || darwin

package connection

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"time"

	"grigdesk.local/tools/client/core/platform/desktop"
	"grigdesk.local/tools/client/core/platform/transport"
)

// Режим remote открывает привязку. В local запуск разрешён только после
// проверки свободного порта в manager, уже запущенный сервер остаётся независимым.
func detectLocal() installation {
	server, err := desktop.Find()
	if errors.Is(err, os.ErrNotExist) {
		return installation{}
	}
	if err != nil {
		return installation{failure: "installationBroken"}
	}
	port := 8140
	if value := os.Getenv("GRIGDESK_PORT"); value != "" {
		port, err = strconv.Atoi(value)
		if err != nil || port < 1 || port > 65535 {
			return installation{failure: "installationBroken"}
		}
	}
	return installation{
		port: port,
		start: func(ctx context.Context) (*Child, string) {
			return startNative(ctx, server, port)
		},
	}
}

// Единственный владелец канала stdin — окно. EOF при выходе или аварии
// передаёт серверу штатное событие закрытия, перезапуск обрабатывает watchChild.
func startNative(ctx context.Context, server desktop.Backend, port int) (*Child, string) {
	home, err := os.UserHomeDir()
	if err != nil || ctx.Err() != nil {
		return nil, "startFailed"
	}
	root := os.Getenv("GRIGDESK_HOME")
	if root == "" {
		root = filepath.Join(home, ".grigdesk")
	}
	state := filepath.Join(root, "state")
	if !filepath.IsAbs(root) || os.MkdirAll(state, 0700) != nil {
		return nil, "startFailed"
	}
	logPath := filepath.Join(state, "grigdesk-server.log")
	log, err := os.OpenFile(logPath, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
	if err != nil {
		return nil, "startFailed"
	}
	defer log.Close()
	cmd := exec.Command(server.Node, server.Entry, "--desktop-child")
	cmd.Dir = server.Root
	cmd.Env = append(os.Environ(), "GRIGDESK_PORT="+strconv.Itoa(port))
	cmd.Stdout, cmd.Stderr = log, log
	desktop.HideConsole(cmd)
	pipe, err := cmd.StdinPipe()
	if err != nil {
		return nil, "startFailed"
	}
	if cmd.Start() != nil {
		pipe.Close()
		return nil, "startFailed"
	}
	child := &Child{channel: pipe, done: make(chan struct{}), port: port}
	go func() {
		_ = cmd.Wait()
		child.code = cmd.ProcessState.ExitCode()
		close(child.done)
	}()
	return child, ""
}

// Приёмка пакета открывает настоящую сессию окна и проверяет штатный выход.
// Работает только с явно выделенными профилем и портом, без доступа к обычным данным.
func ProbeNative() bool {
	if os.Getenv("GRIGDESK_HOME") == "" || os.Getenv("GRIGDESK_PORT") == "" {
		return false
	}
	local := detectLocal()
	ctx, cancel := context.WithTimeout(context.Background(), 75*time.Second)
	defer cancel()
	if local.start == nil || transport.CheckLocal(ctx, local.port) != "refused" {
		return false
	}
	child, reason := local.start(ctx)
	if reason != "" {
		return false
	}
	defer child.channel.Close()
	for {
		select {
		case <-ctx.Done():
			return false
		case <-child.done:
			return false
		case <-time.After(300 * time.Millisecond):
			if transport.CheckLocal(ctx, local.port) == "" {
				child.channel.Close()
				select {
				case <-child.done:
					return child.code == 0
				case <-ctx.Done():
					return false
				}
			}
		}
	}
}
