//go:build linux && !android

package main

import "C"

import (
	"context"
	"fmt"
	"os"
	"time"

	"grigdesk.local/tools/client/core/application"
	"grigdesk.local/tools/utilities/ctl/desktop"
)

// GrigdeskApplyReady передаёт управление для подготовленной пары или отдельного окна.
// Только явный запуск с --apply-update разрешает остановить местный сервер.
//
//export GrigdeskApplyReady
func GrigdeskApplyReady() C.int {
	ctx, cancel := context.WithTimeout(context.Background(), 290*time.Second)
	defer cancel()
	if err := desktop.ApplyWindowUpdate(ctx, application.SelectedServerAPI); err != nil {
		fmt.Fprintln(os.Stderr, "GrigDesk Qt: --apply-update:", err)
		return 1
	}
	return 0
}

// GrigdeskWindowReady вызывается после загрузки корневого QML.
// Подтверждение выпуска не задерживает первый кадр и не принимает команды из QML.
//
//export GrigdeskWindowReady
func GrigdeskWindowReady(product, identity *C.char) {
	version := C.GoString(product)
	releaseID := C.GoString(identity)
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 40*time.Second)
		defer cancel()
		if err := desktop.ConfirmWindow(ctx, version, releaseID); err != nil {
			fmt.Fprintln(os.Stderr, "GrigDesk Qt: boot-proof:", err)
		}
	}()
}
