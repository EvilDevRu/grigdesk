//go:build linux && !android

// Package desktop даёт окну узкий доступ к штатным проверкам grigdesk-ctl.
// Окну не нужны токен CLI и команды остановки или перезапуска.
package desktop

import (
	"context"
	"errors"
	"io"
	"os"
	"strconv"

	"grigdesk.local/tools/utilities/ctl/internal/service"
	"grigdesk.local/tools/utilities/internal/grigdeskapi/localapi"
	"grigdesk.local/tools/utilities/internal/installation"
)

// Settings читает только указанный файл установки. Подстановка команд
// и загрузка настроек из рабочего каталога окна запрещены.
func Settings(path string) (map[string]string, error) {
	data, err := installation.ReadOwnedOrdinary(path, 1<<20)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	env := localapi.ParseDotenv(string(data))
	for _, key := range []string{"GRIGDESK_HOME", "GRIGDESK_ENV_FILE"} {
		if _, ok := env[key]; ok {
			return nil, os.ErrInvalid
		}
	}
	return env, nil
}

// StartService использует ту же проверку порта и WorkingDirectory, что server start.
// Чужая служба и неизвестное состояние запрещают запуск второго экземпляра.
func StartService(ctx context.Context, work string, port int) bool {
	settings := service.Settings{
		ServerWork: work,
		Origin:     "http://127.0.0.1:" + strconv.Itoa(port),
	}
	term := service.Terminal{Stdout: io.Discard, Stderr: io.Discard}
	state := service.ReadMenuServer(ctx, settings)
	switch state.State {
	case "starting", "ready":
		return true
	case "stopped", "failed":
		return service.Server(ctx, settings, service.Action{Name: "start"}, term) == 0
	}
	return false
}

// Registered сверяет описание окна или службы с квитанцией действующего поколения.
// Установка только удалённого клиента не является источником локального сервера.
func Registered(root, id, home string) bool {
	layout, err := installation.Open(root)
	if err != nil {
		return false
	}
	defer layout.Close()

	pointer, err := layout.Current()
	return err == nil && pointer.Server != nil && layout.Receipt.InstallationID == id &&
		layout.Receipt.DataHome == home && layout.Receipt.Mode != "remote"
}

// StartRegistered делегирует старт проверенной программе текущей установки.
// Именно maintenance проверяет владельца процесса и выбирает службу или launcher.
func StartRegistered(ctx context.Context, root, id, home string, settings map[string]string) bool {
	layout, err := installation.Open(root)
	if err != nil {
		return false
	}
	defer layout.Close()
	if layout.Receipt.InstallationID != id || layout.Receipt.DataHome != home {
		return false
	}
	binary, err := layout.Maintenance()
	if err != nil {
		return false
	}
	defer binary.Close()

	log, err := OpenServerLog(home, settings)
	if err != nil {
		return false
	}
	defer log.Close()

	command := binary.CommandContext(ctx, "ctl-runtime", "server", "start")
	command.Dir = root
	command.Stdout = log
	command.Stderr = log
	return command.Run() == nil
}
