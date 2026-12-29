//go:build windows || darwin

package main

import "C"

import "grigdesk.local/tools/client/core/platform/connection"

// GrigdeskProbeNative проверяет локальную пару из установленного пакета.
// Обычный запуск эту точку входа не вызывает.
//
//export GrigdeskProbeNative
func GrigdeskProbeNative() C.int {
	if connection.ProbeNative() {
		return 0
	}
	return 1
}
