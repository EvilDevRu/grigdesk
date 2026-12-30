package connection

import (
	"context"
	"path/filepath"
	"runtime"

	"grigdesk.local/tools/client/core/platform/transport"
)

// ReadServerIdentity доступна только для профиля, выбранного самим приложением.
// Используем существующую привязку без активации сессии рабочего окна.
func ReadServerIdentity(ctx context.Context, profile string) ([]byte, string) {
	shared.Lock()
	client := shared.client
	shared.Unlock()
	if client == nil || client.dir != profile || client.vault == nil {
		return nil, "profilesUnavailable"
	}
	identity, ok := client.vault("")
	if !ok || identity == "" {
		return nil, "keyringUnavailable"
	}
	return ReadSelected(ctx, profile, identity, "/api/system/runtime-identity", 64<<10)
}

// ReadSelected читает сводку без активации профиля, перепривязки и запуска служб.
// При изменении выбора во время запроса отбрасываем ответ прежнего компьютера.
func ReadSelected(ctx context.Context, dir, identity, path string, limit int64) ([]byte, string) {
	if !filepath.IsAbs(dir) || limit <= 0 {
		return nil, "profilesUnavailable"
	}

	saved, err := readProfiles(dir)
	if err != nil {
		return nil, "profilesUnavailable"
	}
	if saved.Selected == "" || saved.Selected == disconnected {
		return nil, "noMachine"
	}

	data, failure := saved.readOnce(ctx, identity, path, limit)
	latest, err := readProfiles(dir)
	if err != nil || latest.Selected != saved.Selected {
		return nil, "noMachine"
	}
	return data, failure
}

// Локальный профиль допустим только в пробном APK с собственной службой.
// Внешний сервер получает запрос по тем же маршрутам, что и при открытии окна.
func (saved profiles) readOnce(ctx context.Context, identity, path string, limit int64) ([]byte, string) {
	if saved.Selected == localID {
		if runtime.GOOS == "android" {
			if local := detectLocal(); local.port != 0 {
				return transport.Exchange(ctx, local.port, "GET", path, nil, transport.Options{Limit: limit})
			}
		}
		return nil, "noMachine"
	}

	for _, entry := range saved.Remotes {
		if entry.Pin == saved.Selected {
			return entry.readOnce(ctx, identity, path, limit)
		}
	}
	return nil, "noMachine"
}

// Для фонового чтения используем только существующий сертификат.
// Его отсутствие не должно создавать новую личность или менять сохранённые данные.
func (p profile) readOnce(ctx context.Context, identity, path string, limit int64) ([]byte, string) {
	m := manager{vault: func(string) (string, bool) { return identity, identity != "" }}
	cert, failure := m.identity(false)
	if failure != "" {
		return nil, failure
	}

	var routes *transport.Routes
	if p.Routes != "" {
		var err error
		routes, err = p.routes(cert)
		if err != nil {
			return nil, "profilesUnavailable"
		}
	}
	remote := transport.NewRoutedRemote(-1, p.Server, cert, routes)
	if remote == nil {
		return nil, "invalidPairing"
	}
	return remote.ReadOnce(ctx, path, limit)
}
