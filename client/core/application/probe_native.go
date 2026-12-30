//go:build windows || darwin

package application

import "grigdesk.local/tools/client/core/platform/connection"

// ProbeNative передаёт проверку установленной пары адаптеру локального соединения.
// Точка входа C ABI знает только приложение, как и при обычном запуске окна.
func ProbeNative() bool {
	return connection.ProbeNative()
}
