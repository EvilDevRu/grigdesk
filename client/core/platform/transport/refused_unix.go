//go:build (linux && (!android || grigdesk_probe)) || darwin

package transport

import (
	"errors"
	"syscall"
)

// Одинаковый признак свободного порта нужен обычному окну и пробной службе Android.
// Прочие сетевые ошибки не разрешают запуск ещё одного процесса.
func connectionRefused(err error) bool {
	return errors.Is(err, syscall.ECONNREFUSED)
}
