package transport

import (
	"context"
	"errors"
	"os/exec"
	"regexp"
	"time"

	"golang.org/x/sys/windows"

	"grigdesk.local/tools/client/core/platform/desktop"
)

var keyPattern = regexp.MustCompile("^[A-Za-z0-9_-]{43}$")

func connectionRefused(err error) bool {
	return errors.Is(err, windows.WSAECONNREFUSED)
}

func localAvailability(int) string {
	return ""
}

// Та же Go-фабрика проверяет DACL при публикации и чтении ключа окна.
// Отказ проверки не разрешает читать файл как обычный текст.
func windowKey(port int) string {
	server, err := desktop.Find()
	path := desktopWindowPath(port)
	if err != nil || path == "" {
		return ""
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, server.Factory, "_windows-read-protected", "file", path)
	desktop.HideConsole(cmd)
	data, err := cmd.Output()
	if err != nil || !keyPattern.Match(data) {
		return ""
	}
	return string(data)
}
