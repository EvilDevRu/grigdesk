//go:build windows || darwin

package application

import "grigdesk.local/tools/client/core/platform/connection"

// ProbeNative проверяет запуск установленной пары в изолированном профиле.
// Точка входа приёмки использует тот же слой, что и обычный запуск клиента.
func ProbeNative() bool {
	return connection.ProbeNative()
}
