//go:build grigdesk_probe

package application

import "grigdesk.local/tools/client/core/platform/transport"

// ConfigureProbe принадлежит только сборке с локальной службой Android.
// Обычный APK не включает ни этот вход, ни локальный транспорт.
func ConfigureProbe(port int, status func() int, readKey func() string) {
	transport.ConfigureProbe(port, status, readKey)
}
